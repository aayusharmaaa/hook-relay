import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PartyPopper, RotateCw } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Dialog } from '../components/Dialog';
import { Button, Card, Empty, ErrorNote, Loading, PageHeader, cx } from '../components/ui';
import { api, type Delivery, type Page } from '../lib/api';
import { relativeTime, shortId, useNow, plural } from '../lib/format';

export function DlqPage() {
  const qc = useQueryClient();
  const now = useNow(5000);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['deliveries', 'dead'],
    queryFn: () => api.get<Page<Delivery>>('/v1/deliveries?status=dead&limit=100').then((r) => r.data),
    refetchInterval: 3000,
  });

  const replay = useMutation({
    mutationFn: (body: { deliveryIds: string[] } | { all: true }) =>
      api.post<{ data: { replayed: number } }>('/v1/dlq/replay', body),
    onSuccess: () => {
      setSelected(new Set());
      setConfirmAll(false);
      void qc.invalidateQueries({ queryKey: ['deliveries'] });
      void qc.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  // Group by endpoint + last error, so "500 x 40 on billing" reads as one problem, not 40 rows.
  const groups = useMemo(() => {
    const map = new Map<string, { endpointUrl: string; error: string; items: Delivery[] }>();
    for (const d of data ?? []) {
      const error = (d.lastError ?? 'Unknown error').replace(/ \(gave up after \d+ attempts\)/, '');
      const key = `${d.endpointId}|${error}`;
      const g = map.get(key) ?? { endpointUrl: d.endpointUrl ?? d.endpointId, error, items: [] };
      g.items.push(d);
      map.set(key, g);
    }
    return [...map.values()];
  }, [data]);

  const toggle = (ids: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  return (
    <>
      <PageHeader
        title="Dead letters"
        subtitle="Deliveries that ran out of retries or were rejected. Fix the receiver, then replay them."
        actions={
          <>
            <Button
              disabled={selected.size === 0}
              loading={replay.isPending && selected.size > 0}
              icon={<RotateCw className="size-4" />}
              onClick={() => replay.mutate({ deliveryIds: [...selected] })}
            >
              Replay selected{selected.size > 0 ? ` (${selected.size})` : ''}
            </Button>
            <Button variant="primary" disabled={!data?.length} onClick={() => setConfirmAll(true)}>
              Replay all
            </Button>
          </>
        }
      />
      <ErrorNote error={replay.error} />

      {isLoading ? (
        <Loading />
      ) : groups.length === 0 ? (
        <Card>
          <Empty icon={<PartyPopper className="size-8" />} title="No dead letters">
            Every delivery either arrived or is still being retried.
          </Empty>
        </Card>
      ) : (
        <div className="space-y-4">
          <AnimatePresence initial={false}>
            {groups.map((g) => {
              const ids = g.items.map((d) => d.id);
              const all = ids.every((id) => selected.has(id));
              return (
                <motion.div
                  key={`${g.endpointUrl}|${g.error}`}
                  layout
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ type: 'spring', bounce: 0, duration: 0.35 }}
                >
                  <Card>
                    <header className="flex items-center gap-3 border-b border-line px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select all ${g.items.length} in this group`}
                        checked={all}
                        onChange={(e) => toggle(ids, e.target.checked)}
                        className="size-4 accent-[#22D3EE]"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-[12.5px]">{g.endpointUrl}</p>
                        <p className="mt-0.5 text-[12.5px] text-bad">{g.error}</p>
                      </div>
                      <span className="tabular text-[13px] text-muted">{g.items.length}</span>
                    </header>
                    <ul className="divide-y divide-line">
                      {g.items.map((d) => (
                        <li key={d.id} className={cx('flex items-center gap-3 px-4 py-2', selected.has(d.id) && 'bg-accent/5')}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${d.id}`}
                            checked={selected.has(d.id)}
                            onChange={(e) => toggle([d.id], e.target.checked)}
                            className="size-4 accent-[#22D3EE]"
                          />
                          <Link to={`/events/${d.eventId}`} className="flex-1 truncate font-mono text-[12.5px] hover:text-accent">
                            {d.eventType}
                          </Link>
                          <span className="font-mono text-[12px] text-faint">{shortId(d.eventId)}</span>
                          <span className="tabular w-16 text-right text-[12.5px] text-muted">
                            {plural(d.totalAttempts, 'try').replace('trys', 'tries')}
                          </span>
                          <span className="tabular w-20 text-right text-[12.5px] text-muted">
                            {relativeTime(d.updatedAt, now)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Card>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      <Dialog
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title={`Replay ${data?.length ?? 0} dead deliveries?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmAll(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={replay.isPending} onClick={() => replay.mutate({ all: true })}>
              Replay all
            </Button>
          </>
        }
      >
        <p className="text-muted">
          Each goes back in the queue with a fresh set of retries. Its attempt history is kept. Receivers that dedupe on
          webhook-id won't process anything twice.
        </p>
      </Dialog>
    </>
  );
}
