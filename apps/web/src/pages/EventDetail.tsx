import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronRight, Clock, RotateCw, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button, Card, CopyText, ErrorNote, Loading, StatusPill, cx } from '../components/ui';
import { api, type Attempt, type EventDetail } from '../lib/api';
import { absoluteTime, clockTime, countdown, duration, useNow } from '../lib/format';

export function EventDetailPage() {
  const { id = '' } = useParams();
  const { data, isLoading, error } = useQuery({
    queryKey: ['event', id],
    queryFn: () => api.get<{ data: EventDetail }>(`/v1/events/${id}`).then((r) => r.data),
    refetchInterval: 1500,
  });

  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNote error={error ?? new Error('Event not found')} />;

  return (
    <>
      <Link to="/events" className="mb-4 inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" /> Events
      </Link>
      <div className="mb-6">
        <h1 className="font-mono text-[20px] font-medium">{data.type}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-4 text-[13px] text-muted">
          <CopyText value={data.id} />
          <span title="Idempotency-Key">
            key <span className="font-mono">{data.idempotencyKey}</span>
          </span>
          <span>{absoluteTime(data.createdAt)}</span>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="self-start lg:col-span-2" title="Payload">
          <pre className="max-h-[32rem] overflow-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed">
            <JsonView value={data.payload} />
          </pre>
        </Card>

        <div className="space-y-4 lg:col-span-3">
          {data.deliveries.length === 0 && (
            <Card>
              <p className="px-4 py-6 text-center text-muted">No endpoint is subscribed to {data.type}, so nothing was sent.</p>
            </Card>
          )}
          {data.deliveries.map((d) => (
            <DeliveryTimeline key={d.id} delivery={d} />
          ))}
        </div>
      </div>
    </>
  );
}

function DeliveryTimeline({ delivery: d }: { delivery: EventDetail['deliveries'][number] }) {
  const now = useNow();
  const qc = useQueryClient();
  const replay = useMutation({
    mutationFn: () => api.post(`/v1/deliveries/${d.id}/replay`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['event', d.eventId] }),
  });
  const finished = d.status === 'dead' || d.status === 'succeeded';

  const summary =
    d.status === 'succeeded'
      ? `delivered after ${d.totalAttempts} attempt${d.totalAttempts === 1 ? '' : 's'}`
      : d.status === 'dead'
        ? `gave up after ${d.totalAttempts} attempt${d.totalAttempts === 1 ? '' : 's'}`
        : d.status === 'retrying'
          ? `attempt ${d.attemptCount + 1} ${countdown(d.nextAttemptAt, now)}`
          : d.status === 'in_flight'
            ? 'sending now'
            : 'waiting for a worker';

  return (
    <Card>
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <Link to={`/endpoints/${d.endpoint.id}`} className="block truncate font-mono text-[12.5px] hover:text-accent">
            {d.endpoint.url}
          </Link>
          <p className="mt-0.5 flex items-center gap-2 text-[12.5px] text-muted">
            <StatusPill status={d.status} /> · {summary}
            {d.replays > 0 && <span className="text-faint">· replayed {d.replays}×</span>}
          </p>
        </div>
        {finished && (
          <Button size="sm" icon={<RotateCw className="size-3.5" />} loading={replay.isPending} onClick={() => replay.mutate()}>
            Replay
          </Button>
        )}
      </header>

      <ol className="relative px-4 py-3">
        {d.attempts.map((a, i) => (
          <AttemptRow key={a.id} attempt={a} last={i === d.attempts.length - 1 && finished} />
        ))}
        {d.status === 'retrying' && (
          <li className="flex items-center gap-3 py-1.5 text-[13px] text-warn">
            <span className="grid size-5 place-items-center rounded-full border border-warn/40 bg-warn/10">
              <Clock className="size-3" />
            </span>
            <span className="tabular">Next attempt {countdown(d.nextAttemptAt, now)}</span>
            {d.lastError?.startsWith('Circuit open') && (
              <span className="text-faint">· circuit open, not counted as an attempt</span>
            )}
          </li>
        )}
        {(d.status === 'pending' || d.status === 'in_flight') && (
          <li className="flex items-center gap-3 py-1.5 text-[13px] text-info">
            <span className="grid size-5 place-items-center">
              <span className="pulse-dot size-2 rounded-full bg-info text-info" />
            </span>
            {d.status === 'in_flight' ? 'Sending…' : (d.lastError ?? 'Queued')}
          </li>
        )}
      </ol>
      <ErrorNote error={replay.error} />
    </Card>
  );
}

function AttemptRow({ attempt: a, last }: { attempt: Attempt; last: boolean }) {
  const [open, setOpen] = useState(false);
  const ok = a.outcome === 'success';
  return (
    <li className="relative">
      {!last && <span className="absolute top-7 bottom-0 left-[9.5px] w-px bg-line" aria-hidden />}
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-md py-1.5 text-left text-[13px] hover:bg-surface-2/60"
      >
        <span
          className={cx(
            'grid size-5 shrink-0 place-items-center rounded-full border',
            ok ? 'border-ok/40 bg-ok/10 text-ok' : 'border-bad/40 bg-bad/10 text-bad',
          )}
        >
          {ok ? <Check className="size-3" /> : <X className="size-3" />}
        </span>
        <span className="tabular w-7 text-faint">#{a.n}</span>
        <span className={cx('tabular w-10 font-mono', ok ? 'text-ok' : 'text-bad')}>{a.responseStatus ?? '—'}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{a.error ?? statusText(a.responseStatus)}</span>
        <span className="tabular w-16 shrink-0 text-right text-faint">{duration(a.durationMs)}</span>
        <span className="tabular w-16 text-right text-faint">{clockTime(a.at)}</span>
        <motion.span animate={{ rotate: open ? 90 : 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.25 }}>
          <ChevronRight className="size-3.5 text-faint" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
            className="overflow-hidden"
          >
            <div className="mb-2 ml-8 grid gap-3 rounded-lg border border-line bg-bg p-3 md:grid-cols-2">
              <HeaderBlock title="Request headers" headers={a.requestHeaders} />
              <div>
                <HeaderBlock title="Response headers" headers={a.responseHeaders} />
                <p className="mt-3 mb-1 text-[12px] font-medium text-muted">Response body</p>
                <pre className="max-h-40 overflow-auto font-mono text-[12px] break-all whitespace-pre-wrap text-ink">
                  {a.responseBody || <span className="text-faint">(empty)</span>}
                </pre>
              </div>
              <p className="text-[12px] text-faint md:col-span-2">
                Sent by <span className="font-mono">{a.workerId}</span> to <span className="font-mono">{a.url}</span>
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function HeaderBlock({ title, headers }: { title: string; headers: Record<string, string> }) {
  const entries = Object.entries(headers ?? {});
  return (
    <div className="min-w-0">
      <p className="mb-1 text-[12px] font-medium text-muted">{title}</p>
      {entries.length === 0 ? (
        <p className="text-[12px] text-faint">none</p>
      ) : (
        <dl className="space-y-0.5 font-mono text-[12px]">
          {entries.map(([k, v]) => (
            <div key={k} className="flex gap-2">
              <dt className="shrink-0 text-faint">{k}:</dt>
              <dd className="min-w-0 truncate" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function statusText(status: number | null) {
  const texts: Record<number, string> = {
    200: 'OK',
    201: 'Created',
    202: 'Accepted',
    204: 'No Content',
    400: 'Bad Request',
    401: 'Unauthorized (signature rejected?)',
    404: 'Not Found',
    408: 'Request Timeout',
    410: 'Gone: endpoint disabled',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
  };
  return status === null ? '' : (texts[status] ?? '');
}

/** Small syntax-coloured JSON renderer. */
function JsonView({ value, indent = 0 }: { value: unknown; indent?: number }): React.ReactNode {
  const pad = '  '.repeat(indent);
  if (value === null) return <span className="text-faint">null</span>;
  if (typeof value === 'string') return <span className="text-ok">"{value}"</span>;
  if (typeof value === 'number' || typeof value === 'boolean') return <span className="text-info">{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return (
      <>
        {'[\n'}
        {value.map((v, i) => (
          <span key={i}>
            {pad}
            {'  '}
            <JsonView value={v} indent={indent + 1} />
            {i < value.length - 1 ? ',' : ''}
            {'\n'}
          </span>
        ))}
        {pad}]
      </>
    );
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    return (
      <>
        {'{\n'}
        {entries.map(([k, v], i) => (
          <span key={k}>
            {pad}
            {'  '}
            <span className="text-accent">"{k}"</span>: <JsonView value={v} indent={indent + 1} />
            {i < entries.length - 1 ? ',' : ''}
            {'\n'}
          </span>
        ))}
        {pad}
        {'}'}
      </>
    );
  }
  return String(value);
}
