import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Link2, Trash2, Zap } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Link } from 'react-router';
import { Segmented } from '../components/Segmented';
import { Button, Card, Empty, ErrorNote, PageHeader, cx } from '../components/ui';
import { RECEIVER_INTERNAL_URL, RECEIVER_URL, api, receiverApi, type Endpoint } from '../lib/api';
import { clockTime, shortId } from '../lib/format';

type Mode = 'healthy' | 'error500' | 'timeout' | 'slow' | 'flaky' | 'ratelimit' | 'gone';

interface LogEntry {
  at: string;
  hook: string;
  webhookId: string | null;
  eventType: string | null;
  mode: Mode;
  responseStatus: number;
  signature: 'valid' | 'invalid' | 'no_secret';
  signatureReason?: string;
  duplicate: boolean;
}

const modeOptions: { value: Mode; label: string; tone?: 'ok' | 'bad' | 'warn' }[] = [
  { value: 'healthy', label: 'Healthy', tone: 'ok' },
  { value: 'error500', label: '500', tone: 'bad' },
  { value: 'timeout', label: 'Timeout', tone: 'bad' },
  { value: 'slow', label: 'Slow 3s', tone: 'warn' },
  { value: 'flaky', label: 'Flaky 50%', tone: 'warn' },
  { value: 'ratelimit', label: '429 Retry-After', tone: 'warn' },
  { value: 'gone', label: '410 Gone', tone: 'bad' },
];

const modeHelp: Record<Mode, string> = {
  healthy: 'Returns 200. Deliveries succeed on the first try.',
  error500: 'Returns 500. Watch retries back off, then land in dead letters. After 5 failures the circuit opens.',
  timeout: "Hangs for 15s, longer than the worker's 10s timeout. Counts as a retryable failure.",
  slow: 'Waits 3s, then returns 200. Shows up in p95 latency.',
  flaky: 'Returns 500 half the time. Most deliveries succeed after a retry or two.',
  ratelimit: 'Returns 429 with Retry-After: 5. The worker waits exactly that long instead of its own backoff.',
  gone: 'Returns 410. The delivery fails immediately and the endpoint is disabled.',
};

const DEMO_URL = `${RECEIVER_INTERNAL_URL}/hooks/demo`;
const eventTypes = ['payment.succeeded', 'payment.failed', 'invoice.paid', 'customer.created'];

export function ChaosPage() {
  const qc = useQueryClient();
  const control = useQuery({
    queryKey: ['receiver', 'control'],
    queryFn: () => receiverApi.get<{ data: { mode: Mode; hooks: string[] } }>('/control').then((r) => r.data),
    refetchInterval: 3000,
  });
  const log = useQuery({
    queryKey: ['receiver', 'log'],
    queryFn: () => receiverApi.get<{ data: LogEntry[] }>('/log').then((r) => r.data),
    refetchInterval: 1500,
  });
  const endpoints = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => api.get<{ data: Endpoint[] }>('/v1/endpoints').then((r) => r.data),
  });
  const demo = endpoints.data?.find((ep) => ep.url === DEMO_URL);
  const connected = Boolean(demo && control.data?.hooks.includes('demo'));

  const setMode = useMutation({
    mutationFn: (mode: Mode) => receiverApi.put('/control', { mode }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['receiver', 'control'] }),
  });

  /** Creates the demo endpoint if needed, then hands its secret to the receiver so it can verify signatures. */
  const connect = useMutation({
    mutationFn: async () => {
      let secret: string;
      if (demo) {
        secret = (await api.get<{ data: { secret: string } }>(`/v1/endpoints/${demo.id}/secret`)).data.secret;
        if (demo.status !== 'active') await api.patch(`/v1/endpoints/${demo.id}`, { status: 'active' });
      } else {
        const created = await api.post<{ data: { secret: string } }>('/v1/endpoints', {
          url: DEMO_URL,
          description: 'Chaos Receiver (demo)',
          eventTypes: ['*'],
        });
        secret = created.data.secret;
      }
      await receiverApi.put('/secrets/demo', { secret });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['endpoints'] });
      void qc.invalidateQueries({ queryKey: ['receiver'] });
    },
  });

  const burst = useMutation({
    mutationFn: async (count: number) => {
      await Promise.all(
        Array.from({ length: count }, (_, i) =>
          api.post(
            '/v1/events',
            {
              type: eventTypes[i % eventTypes.length],
              payload: {
                orderId: `ord_${Math.random().toString(36).slice(2, 10)}`,
                amount: Math.round(Math.random() * 50_000) / 100,
                currency: 'INR',
              },
            },
            { 'Idempotency-Key': crypto.randomUUID() },
          ),
        ),
      );
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['overview'] }),
  });

  const clear = useMutation({
    mutationFn: () => receiverApi.del('/log'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['receiver', 'log'] }),
  });

  const mode = control.data?.mode ?? 'healthy';
  const stats = (log.data ?? []).reduce(
    (acc, e) => {
      acc.total++;
      if (e.responseStatus < 300) acc.ok++;
      if (e.duplicate) acc.dup++;
      if (e.signature === 'invalid') acc.badSig++;
      return acc;
    },
    { total: 0, ok: 0, dup: 0, badSig: 0 },
  );

  return (
    <>
      <PageHeader
        title="Chaos receiver"
        subtitle="A webhook receiver you can break on purpose, to watch retries, the circuit breaker and the dead-letter queue work."
      />

      {control.error ? (
        <Card>
          <Empty icon={<FlaskConical className="size-8" />} title="Chaos Receiver isn't reachable">
            Start it with <span className="font-mono text-ink">npm run dev -w @hookrelay/receiver</span>, or{' '}
            <span className="font-mono text-ink">docker compose up</span>. Looking for it at{' '}
            <span className="font-mono">{RECEIVER_URL}</span>.
          </Empty>
        </Card>
      ) : (
        <>
          <Card className="mb-4">
            <div className="flex flex-wrap items-center gap-4 px-4 py-4">
              <div className="min-w-0 flex-1">
                <p className="font-medium">1. Connect the demo endpoint</p>
                <p className="mt-0.5 text-[13px] text-muted">
                  {connected ? (
                    <>
                      Connected:{' '}
                      <Link to={`/endpoints/${demo!.id}`} className="font-mono text-accent">
                        {DEMO_URL}
                      </Link>
                      . Signatures are verified with its secret.
                    </>
                  ) : (
                    <>Creates an endpoint for {DEMO_URL} and gives the receiver its secret.</>
                  )}
                </p>
              </div>
              <Button
                variant={connected ? 'secondary' : 'primary'}
                icon={<Link2 className="size-4" />}
                loading={connect.isPending}
                onClick={() => connect.mutate()}
              >
                {connected ? 'Reconnect' : 'Connect'}
              </Button>
            </div>
            <div className="border-t border-line px-4 py-4">
              <p className="mb-2.5 font-medium">2. Choose how the receiver behaves</p>
              <Segmented label="Receiver mode" size="sm" value={mode} onChange={(m) => setMode.mutate(m)} options={modeOptions} />
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={mode}
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.15 }}
                  className="mt-2.5 text-[13px] text-muted"
                >
                  {modeHelp[mode]}
                </motion.p>
              </AnimatePresence>
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-4">
              <div className="min-w-0 flex-1">
                <p className="font-medium">3. Send events</p>
                <p className="mt-0.5 text-[13px] text-muted">
                  Then open any event to watch its delivery timeline. Replay a succeeded one to see the receiver flag the
                  duplicate.
                </p>
              </div>
              <Button
                icon={<Zap className="size-4" />}
                loading={burst.isPending && burst.variables === 1}
                onClick={() => burst.mutate(1)}
              >
                Send 1
              </Button>
              <Button
                variant="primary"
                icon={<Zap className="size-4" />}
                loading={burst.isPending && burst.variables === 20}
                onClick={() => burst.mutate(20)}
              >
                Fire 20
              </Button>
            </div>
            <div className="px-4 pb-3">
              <ErrorNote error={connect.error ?? setMode.error ?? burst.error} />
            </div>
          </Card>

          <Card
            title={
              <span className="flex gap-4">
                <span>What the receiver got</span>
                <span className="tabular text-faint">
                  {stats.total} requests · {stats.ok} accepted · {stats.dup} duplicates ignored · {stats.badSig} bad signatures
                </span>
              </span>
            }
            action={
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => clear.mutate()}>
                Clear
              </Button>
            }
          >
            {log.data?.length === 0 ? (
              <Empty title="Nothing received yet">Connect, then send some events.</Empty>
            ) : (
              <table className="w-full text-left text-[12.5px]">
                <thead className="border-b border-line text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">Time</th>
                    <th className="px-4 py-2 font-medium">webhook-id</th>
                    <th className="px-4 py-2 font-medium">Type</th>
                    <th className="px-4 py-2 font-medium">Mode</th>
                    <th className="px-4 py-2 font-medium">Replied</th>
                    <th className="px-4 py-2 font-medium">Signature</th>
                    <th className="px-4 py-2 font-medium">Processed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  <AnimatePresence initial={false}>
                    {log.data?.slice(0, 60).map((e) => (
                      <motion.tr
                        key={`${e.at}-${e.webhookId}`}
                        layout="position"
                        initial={{ opacity: 0, backgroundColor: 'rgba(34,211,238,0.08)' }}
                        animate={{ opacity: 1, backgroundColor: 'rgba(34,211,238,0)' }}
                        transition={{ duration: 0.8 }}
                      >
                        <td className="tabular px-4 py-2 text-muted">{clockTime(e.at)}</td>
                        <td className="px-4 py-2 font-mono text-muted">{e.webhookId ? shortId(e.webhookId) : '—'}</td>
                        <td className="px-4 py-2 font-mono">{e.eventType ?? '—'}</td>
                        <td className="px-4 py-2 text-muted">{e.mode}</td>
                        <td className={cx('px-4 py-2 font-mono', e.responseStatus < 300 ? 'text-ok' : 'text-bad')}>
                          {e.responseStatus}
                        </td>
                        <td className="px-4 py-2">
                          <span
                            className={cx(
                              e.signature === 'valid' ? 'text-ok' : e.signature === 'invalid' ? 'text-bad' : 'text-faint',
                            )}
                          >
                            {e.signature === 'valid'
                              ? 'valid'
                              : e.signature === 'invalid'
                                ? `invalid (${e.signatureReason})`
                                : 'no secret'}
                          </span>
                        </td>
                        <td className="px-4 py-2">
                          {e.duplicate ? (
                            <span className="text-warn">duplicate, skipped</span>
                          ) : e.responseStatus < 300 ? (
                            <span className="text-ok">yes</span>
                          ) : (
                            <span className="text-faint">no</span>
                          )}
                        </td>
                      </motion.tr>
                    ))}
                  </AnimatePresence>
                </tbody>
              </table>
            )}
          </Card>
        </>
      )}
    </>
  );
}
