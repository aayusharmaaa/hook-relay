import { Boxes, Cpu, Database, Globe, RotateCcw, Send, Server, Skull } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  SIM_CIRCUIT,
  SIM_RETRY,
  SIM_TIMEOUT_MS,
  counts,
  createSim,
  replayDead,
  seconds,
  send,
  setMode,
  tick,
  type ReceiverMode,
  type SimDelivery,
  type SimState,
  type Tone,
} from '../../lib/simulator';
import { Segmented } from '../Segmented';
import { Button, StatusPill, cx } from '../ui';

/** Simulated milliseconds per real millisecond. Every timing on screen is in simulated time. */
const SPEED = 10;
/** Longest simulated step per frame, so a backgrounded tab doesn't jump minutes ahead on return. */
const MAX_STEP = 250;
const AUTO_EVERY_MS = 2_600;
const TYPES = ['payment.succeeded', 'invoice.paid', 'order.created', 'customer.updated', 'payment.failed'];

const spring = { type: 'spring', bounce: 0, duration: 0.35 } as const;

function useSimulation(autoTraffic: boolean) {
  const [state, setState] = useState<SimState>(() => send(createSim('healthy'), 'payment.succeeded', 'order-1042'));
  const lastKey = useRef('order-1042');

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const frame = (t: number) => {
      const step = Math.min(MAX_STEP, (t - last) * SPEED);
      last = t;
      setState((s) => tick(s, s.now + step));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const sendOne = useCallback(() => {
    setState((s) => {
      const key = `order-${1043 + s.seq}`;
      lastKey.current = key;
      return send(s, TYPES[s.seq % TYPES.length]!, key);
    });
  }, []);

  useEffect(() => {
    if (!autoTraffic) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') sendOne();
    }, AUTO_EVERY_MS);
    return () => clearInterval(id);
  }, [autoTraffic, sendOne]);

  return {
    state,
    sendOne,
    resendSameKey: () => setState((s) => send(s, 'payment.succeeded', lastKey.current)),
    setMode: (m: ReceiverMode) => setState((s) => setMode(s, m)),
    replay: () => setState(replayDead),
    reset: () => {
      lastKey.current = 'order-1042';
      setState((s) => send(createSim(s.mode), 'payment.succeeded', 'order-1042'));
    },
  };
}

/** Horizontal centre of each pipeline stage, in % of the strip's width. */
const X = { app: 10, api: 30, queue: 50, workers: 70, receiver: 90 };

const toneText: Record<Tone, string> = {
  ok: 'text-ok',
  bad: 'text-bad',
  warn: 'text-warn',
  info: 'text-info',
  muted: 'text-muted',
};

export function DeliverySimulator() {
  const [auto, setAuto] = useState(true);
  const sim = useSimulation(auto);
  const s = sim.state;
  const c = counts(s);
  const circuit = s.circuit;

  return (
    <div className="overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-2xl shadow-black/40">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] text-muted">Receiver answers</span>
          <Segmented<ReceiverMode>
            label="How the receiver answers"
            size="sm"
            value={s.mode}
            onChange={sim.setMode}
            options={[
              { value: 'healthy', label: '200 OK', tone: 'ok' },
              { value: 'failing', label: '500 error', tone: 'bad' },
              { value: 'timeout', label: 'Timeout', tone: 'warn' },
              { value: 'flaky', label: 'Flaky', tone: 'warn' },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Toggle checked={auto} onChange={setAuto} label="Auto traffic" />
          <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} onClick={sim.sendOne}>
            Send event
          </Button>
          <Button size="sm" onClick={sim.resendSameKey} title="Repeat the last request with the same Idempotency-Key">
            Same key again
          </Button>
          <Button
            size="sm"
            variant={c.dead > 0 ? 'danger' : 'secondary'}
            icon={<RotateCcw className="size-3.5" />}
            onClick={sim.replay}
            disabled={c.dead === 0}
          >
            Replay dead letters{c.dead > 0 ? ` (${c.dead})` : ''}
          </Button>
          <Button size="sm" variant="ghost" onClick={sim.reset}>
            Reset
          </Button>
        </div>
      </div>

      <Pipeline state={s} />

      {/* Counters */}
      <div className="grid grid-cols-2 border-y border-line sm:grid-cols-5">
        <Counter label="Queued" value={c.queued + c.inFlight} />
        <Counter label="Retrying" value={c.retrying} tone={c.retrying ? 'warn' : undefined} />
        <Counter label="Delivered" value={c.succeeded} tone="ok" />
        <Counter label="Dead letters" value={c.dead} tone={c.dead ? 'bad' : undefined} />
        <Counter
          label="Circuit"
          value={circuit.state === 'closed' ? 'closed' : circuit.state === 'open' ? 'open' : 'probing'}
          hint={circuit.state === 'open' ? `probe in ${seconds(Math.max(0, circuit.openUntil - s.now))}` : undefined}
          tone={circuit.state === 'closed' ? 'ok' : circuit.state === 'open' ? 'bad' : 'warn'}
        />
      </div>

      <div className="grid lg:grid-cols-[1.25fr_1fr]">
        <section aria-label="Deliveries" className="border-line lg:border-r">
          <h3 className="px-5 pt-4 pb-2 text-[12.5px] font-medium text-muted">Deliveries</h3>
          <ul className="px-2 pb-3">
            <AnimatePresence initial={false}>
              {s.deliveries.slice(0, 6).map((d) => (
                <motion.li
                  key={d.id}
                  layout
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={spring}
                  className="flex items-center gap-3 rounded-lg px-3 py-2"
                >
                  <span className="w-16 shrink-0 font-mono text-[12px] text-faint">{d.id}</span>
                  <span className="hidden w-36 shrink-0 truncate font-mono text-[12.5px] sm:inline">{d.type}</span>
                  <StatusPill status={d.status} className="w-24 shrink-0" />
                  <AttemptDots d={d} />
                  <span className="ml-auto shrink-0 text-right text-[12px] text-muted tabular">{deliveryNote(d, s)}</span>
                </motion.li>
              ))}
            </AnimatePresence>
            {s.deliveries.length === 0 && <li className="px-3 py-6 text-center text-muted">Send an event to start.</li>}
          </ul>
        </section>
        <section aria-label="Engine log" className="border-t border-line lg:border-t-0">
          <h3 className="px-5 pt-4 pb-2 text-[12.5px] font-medium text-muted">Engine log</h3>
          <ol className="h-[236px] space-y-1 overflow-hidden px-5 pb-4 font-mono text-[11.5px] leading-relaxed">
            {s.log.slice(0, 9).map((l) => (
              <li key={l.id} className={cx('truncate', toneText[l.tone])}>
                <span className="mr-2 text-faint tabular">{(l.at / 1000).toFixed(1).padStart(6, ' ')}s</span>
                {l.text}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <p className="border-t border-line px-5 py-3 text-[12px] text-faint">
        Runs in your browser at {SPEED}× speed, with the engine's real rules: {SIM_RETRY.maxAttempts} attempts, exponential
        backoff from {seconds(SIM_RETRY.baseMs)} with full jitter (capped at {seconds(SIM_RETRY.capMs)}), a{' '}
        {seconds(SIM_TIMEOUT_MS)} timeout, and a circuit that opens after {SIM_CIRCUIT.failureThreshold} failures in a row
        for {seconds(SIM_CIRCUIT.cooldownMs)}. Times are simulated.
      </p>
    </div>
  );
}

function deliveryNote(d: SimDelivery, s: SimState): string {
  if (d.status === 'succeeded') return `delivered on attempt ${d.attempts.length}`;
  if (d.status === 'dead') return `dead after ${d.attemptCount} attempts`;
  if (d.status === 'in_flight') return `attempt ${d.attemptCount} sending…`;
  if (d.deferred) return 'waiting on circuit';
  if (d.status === 'retrying') {
    return `retry ${d.attemptCount + 1}/${SIM_RETRY.maxAttempts} in ${seconds(Math.max(0, d.nextAttemptAt - s.now))}`;
  }
  return 'queued';
}

function AttemptDots({ d }: { d: SimDelivery }) {
  return (
    <span className="flex min-w-0 items-center gap-1" aria-label={`${d.attempts.length} attempts`}>
      {d.attempts.slice(-10).map((a) => (
        <span
          key={a.n}
          title={`Attempt ${a.n}`}
          className={cx(
            'size-1.5 shrink-0 rounded-full',
            !a.done ? 'bg-info pulse-dot text-info' : a.outcome === 'ok' ? 'bg-ok' : a.outcome === 'timeout' ? 'bg-warn' : 'bg-bad',
          )}
        />
      ))}
    </span>
  );
}

function Counter({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: 'ok' | 'bad' | 'warn';
}) {
  return (
    <div className="border-r border-b border-line px-5 py-3 sm:border-b-0 sm:last:border-r-0">
      <p className="text-[12px] text-muted">{label}</p>
      <p
        className={cx(
          'tabular mt-0.5 text-[20px] font-semibold tracking-tight',
          tone === 'ok' && 'text-ok',
          tone === 'bad' && 'text-bad',
          tone === 'warn' && 'text-warn',
        )}
      >
        {value}
      </p>
      {hint && <p className="text-[11.5px] text-faint tabular">{hint}</p>}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="mr-1 inline-flex h-7 items-center gap-2 rounded-lg px-1.5 text-[13px] text-muted hover:text-ink"
    >
      <span className={cx('relative h-[18px] w-[30px] rounded-full transition-colors duration-200', checked ? 'bg-accent' : 'bg-line-strong')}>
        <motion.span
          className="absolute top-[2px] left-[2px] size-[14px] rounded-full bg-white shadow"
          animate={{ x: checked ? 12 : 0 }}
          transition={{ type: 'spring', bounce: 0, duration: 0.25 }}
        />
      </span>
      {label}
    </button>
  );
}

/** The flow: app → API → queue → workers → receiver, with each request drawn where it actually is. */
function Pipeline({ state: s }: { state: SimState }) {
  const reduce = useReducedMotion();
  const c = counts(s);
  const busy = s.workers.filter(Boolean).length;
  const circuit = s.circuit;

  // Requests between a worker and the receiver, positioned by how far through the request they are.
  const inFlight = s.deliveries.flatMap((d) =>
    d.attempts
      .filter((a) => !a.done)
      .map((a) => ({ id: `${d.id}-${a.n}`, p: Math.min(1, (s.now - a.startedAt) / (a.endsAt - a.startedAt)), timeout: a.outcome === 'timeout' })),
  );
  // Just-accepted events travelling from the app into the queue.
  const arriving = s.deliveries.filter((d) => s.now - d.createdAt < 1_500 && d.attempts.length === 0);
  // Responses that came back in the last moment, shown as a flash at the receiver.
  const flashes = s.deliveries.flatMap((d) =>
    d.attempts.filter((a) => a.done && s.now - a.endsAt < 900).map((a) => ({ id: `${d.id}-${a.n}`, ok: a.outcome === 'ok' })),
  );

  const receiverTone = circuit.state === 'open' ? 'bad' : s.mode === 'healthy' ? 'ok' : 'warn';
  const receiverLabel = { healthy: '200 OK', failing: '500 error', timeout: 'times out', flaky: 'flaky' }[s.mode];

  return (
    <div className="relative px-2 py-8 sm:px-5" aria-hidden>
      <div className="relative h-[124px]">
        {/* The wire. */}
        <div className="absolute top-[38px] right-[10%] left-[10%] h-px bg-gradient-to-r from-line-strong via-line-strong to-line-strong" />

        <Stage x={X.app} icon={<Globe className="size-4" />} label="Your app" sub="POST /v1/events" />
        <Stage x={X.api} icon={<Server className="size-4" />} label="API" sub="202 Accepted" />
        <Stage x={X.queue} icon={<Database className="size-4" />} label="MongoDB queue" sub={`${c.queued + c.retrying} waiting`} active={c.queued + c.retrying > 0} />
        <Stage
          x={X.workers}
          icon={<Cpu className="size-4" />}
          label="Workers × 2"
          sub={
            <span className="inline-flex items-center gap-1.5">
              {s.workers.map((w, i) => (
                <span key={i} className={cx('size-1.5 rounded-full', w ? 'bg-info' : 'bg-line-strong')} />
              ))}
              {busy ? `${busy} sending` : 'idle'}
            </span>
          }
          active={busy > 0}
        />
        <Stage
          x={X.receiver}
          icon={circuit.state === 'open' ? <Skull className="size-4" /> : <Boxes className="size-4" />}
          label="Receiver"
          sub={circuit.state === 'open' ? 'circuit open' : circuit.state === 'half_open' ? 'probing' : receiverLabel}
          tone={receiverTone}
        />

        {/* Packets. Positions come straight from the simulation clock, so pausing or changing mode
            never makes them jump. */}
        {arriving.map((d) => {
          const p = Math.min(1, (s.now - d.createdAt) / 1_500);
          return <Packet key={d.id} x={X.app + (X.queue - X.app) * p} className="bg-accent text-accent" />;
        })}
        {inFlight.map((f) => (
          <Packet
            key={f.id}
            x={X.workers + (X.receiver - X.workers) * f.p}
            className={f.timeout && f.p > 0.6 ? 'bg-warn text-warn' : 'bg-info text-info'}
          />
        ))}
        <AnimatePresence>
          {flashes.map((f) => (
            <motion.span
              key={f.id}
              initial={{ opacity: 0.9, scale: 0.6 }}
              animate={{ opacity: 0, scale: reduce ? 1 : 2.4 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6, ease: 'easeOut' }}
              className={cx('pointer-events-none absolute top-[30px] size-4 -translate-x-1/2 rounded-full', f.ok ? 'bg-ok/50' : 'bg-bad/50')}
              style={{ left: `${X.receiver}%` }}
            />
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}

function Stage({
  x,
  icon,
  label,
  sub,
  active,
  tone,
}: {
  x: number;
  icon: ReactNode;
  label: string;
  sub: ReactNode;
  active?: boolean;
  tone?: 'ok' | 'bad' | 'warn';
}) {
  return (
    <div className="absolute top-0 flex w-[19%] -translate-x-1/2 flex-col items-center text-center" style={{ left: `${x}%` }}>
      <div
        className={cx(
          'relative z-10 grid size-[76px] place-items-center rounded-2xl border bg-surface-2 transition-colors duration-300',
          tone === 'bad' ? 'border-bad/50 text-bad' : tone === 'warn' ? 'border-warn/40 text-warn' : tone === 'ok' ? 'border-ok/40 text-ok' : active ? 'border-accent/50 text-accent' : 'border-line-strong text-muted',
        )}
      >
        {icon}
      </div>
      <p className="mt-2 truncate text-[12.5px] font-medium max-sm:text-[11px]">{label}</p>
      <p className="truncate text-[11.5px] text-muted max-sm:hidden">{sub}</p>
    </div>
  );
}

function Packet({ x, className }: { x: number; className: string }) {
  return (
    <span
      className={cx('absolute top-[34px] z-20 size-2.5 -translate-x-1/2 rounded-full shadow-[0_0_12px_currentColor]', className)}
      style={{ left: `${x}%` }}
    />
  );
}
