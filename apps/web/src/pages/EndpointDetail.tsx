import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, EyeOff, Pause, Play, RotateCcw, Send, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Dialog } from '../components/Dialog';
import { Button, Card, CopyText, Empty, ErrorNote, Kpi, Loading, StatusPill } from '../components/ui';
import { api, type Delivery, type Endpoint, type Page } from '../lib/api';
import { absoluteTime, countdown, percent, relativeTime, useNow, plural } from '../lib/format';

export function EndpointDetailPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const now = useNow();
  const [revealed, setRevealed] = useState(false);
  const [confirm, setConfirm] = useState<'rotate' | 'delete' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const ep = useQuery({
    queryKey: ['endpoint', id],
    queryFn: () => api.get<{ data: Endpoint }>(`/v1/endpoints/${id}`).then((r) => r.data),
    refetchInterval: 2000,
  });
  const secret = useQuery({
    queryKey: ['endpoint', id, 'secret'],
    queryFn: () => api.get<{ data: { secret: string; activeSecrets: number } }>(`/v1/endpoints/${id}/secret`).then((r) => r.data),
    enabled: revealed,
  });
  const deliveries = useQuery({
    queryKey: ['deliveries', 'endpoint', id],
    queryFn: () => api.get<Page<Delivery>>(`/v1/deliveries?endpointId=${id}&limit=15`).then((r) => r.data),
    refetchInterval: 2000,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['endpoint', id] });
    void qc.invalidateQueries({ queryKey: ['endpoints'] });
  };

  const test = useMutation({
    mutationFn: () => api.post<{ data: { eventId: string } }>(`/v1/endpoints/${id}/test`),
    onSuccess: () => {
      setNotice('Test event queued. Watch it arrive below.');
      void qc.invalidateQueries({ queryKey: ['deliveries'] });
    },
  });
  const setStatus = useMutation({
    mutationFn: (status: 'active' | 'paused') => api.patch(`/v1/endpoints/${id}`, { status }),
    onSuccess: refresh,
  });
  const rotate = useMutation({
    mutationFn: () => api.post<{ data: { secret: string } }>(`/v1/endpoints/${id}/rotate-secret`),
    onSuccess: () => {
      setConfirm(null);
      setRevealed(true);
      setNotice('Secret rotated. The old secret keeps signing for 24 hours so receivers can switch over.');
      void qc.invalidateQueries({ queryKey: ['endpoint', id, 'secret'] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/v1/endpoints/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['endpoints'] });
      navigate('/endpoints');
    },
  });

  if (ep.isLoading) return <Loading />;
  if (ep.error || !ep.data) return <ErrorNote error={ep.error ?? new Error('Endpoint not found')} />;
  const e = ep.data;
  const h = e.health;

  return (
    <>
      <Link to="/endpoints" className="mb-4 inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" /> Endpoints
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate font-mono text-[18px] font-medium">{e.url}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px] text-muted">
            <StatusPill status={e.status} />
            <StatusPill status={e.circuit.state} />
            <CopyText value={e.id} />
            <span className="font-mono text-[12px]">{e.eventTypes.join(', ')}</span>
          </div>
          {e.disabledReason && <p className="mt-2 text-[13px] text-bad">{e.disabledReason}</p>}
          {e.circuit.state === 'open' && e.circuit.openUntil && (
            <p className="mt-2 text-[13px] text-bad">
              {e.circuit.failures} failures in a row. Sending paused, probing again {countdown(e.circuit.openUntil, now)}. Queued
              deliveries keep their retry budget.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            icon={<Send className="size-4" />}
            loading={test.isPending}
            onClick={() => test.mutate()}
            disabled={e.status === 'disabled'}
          >
            Send test event
          </Button>
          {e.status === 'active' ? (
            <Button icon={<Pause className="size-4" />} onClick={() => setStatus.mutate('paused')} loading={setStatus.isPending}>
              Pause
            </Button>
          ) : (
            <Button icon={<Play className="size-4" />} onClick={() => setStatus.mutate('active')} loading={setStatus.isPending}>
              {e.status === 'disabled' ? 'Re-enable' : 'Resume'}
            </Button>
          )}
          <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setConfirm('delete')}>
            Delete
          </Button>
        </div>
      </div>

      {notice && (
        <p className="mb-4 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-[13px] text-accent" role="status">
          {notice}
        </p>
      )}
      <ErrorNote error={test.error ?? setStatus.error} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Success, 24h" value={percent(h?.successRate24h ?? null)} />
        <Kpi label="Attempts, 24h" value={h?.attempts24h ?? 0} />
        <Kpi label="Queued or retrying" value={h?.backlog ?? 0} />
        <Kpi label="Dead letters" value={h?.dead ?? 0} tone={(h?.dead ?? 0) > 0 ? 'bad' : undefined} />
      </div>

      <Card className="mt-4" title="Signing secret">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <div className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 py-2">
            {revealed && secret.data ? (
              <CopyText value={secret.data.secret} className="text-ink" />
            ) : (
              <span className="font-mono text-[12.5px] text-faint">whsec_••••••••••••••••••••••••••••••••</span>
            )}
          </div>
          <Button
            size="sm"
            icon={revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            onClick={() => setRevealed(!revealed)}
          >
            {revealed ? 'Hide' : 'Reveal'}
          </Button>
          <Button size="sm" icon={<RotateCcw className="size-3.5" />} onClick={() => setConfirm('rotate')}>
            Rotate
          </Button>
        </div>
        {revealed && (secret.data?.activeSecrets ?? 0) > 1 && (
          <p className="border-t border-line px-4 py-2.5 text-[12.5px] text-muted">
            {secret.data?.activeSecrets} secrets are signing right now (rotation in progress).
          </p>
        )}
      </Card>

      <Card className="mt-4" title="Recent deliveries">
        {deliveries.data?.length === 0 ? (
          <Empty title="No deliveries yet">Send a test event to see one arrive.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {deliveries.data?.map((d) => (
              <li key={d.id}>
                <Link to={`/events/${d.eventId}`} className="flex items-center gap-4 px-4 py-2.5 hover:bg-surface-2">
                  <span className="w-24">
                    <StatusPill status={d.status} />
                  </span>
                  <span className="flex-1 truncate font-mono text-[12.5px]">{d.eventType}</span>
                  <span className="hidden w-60 truncate text-[12.5px] text-faint md:block">{d.lastError ?? ''}</span>
                  <span className="tabular w-20 text-right text-[12.5px] text-muted">
                    {plural(d.totalAttempts, 'try').replace('trys', 'tries')}
                  </span>
                  <span className="tabular w-24 text-right text-[12.5px] text-muted" title={absoluteTime(d.updatedAt)}>
                    {relativeTime(d.updatedAt, now)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Dialog
        open={confirm === 'rotate'}
        onClose={() => setConfirm(null)}
        title="Rotate signing secret?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={rotate.isPending} onClick={() => rotate.mutate()}>
              Rotate secret
            </Button>
          </>
        }
      >
        <p className="text-muted">
          A new secret is created. For 24 hours, requests are signed with both the old and the new one, so your receiver keeps
          verifying while you update it.
        </p>
        <ErrorNote error={rotate.error} />
      </Dialog>

      <Dialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        title="Delete this endpoint?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              Delete endpoint
            </Button>
          </>
        }
      >
        <p className="text-muted">
          This can't be undone. {h?.backlog ?? 0} queued deliveries will be moved to dead letters. Delivery history is kept.
        </p>
        <ErrorNote error={remove.error} />
      </Dialog>
    </>
  );
}
