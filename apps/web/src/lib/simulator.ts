/**
 * A browser-only model of the HookRelay delivery engine, for the landing page.
 *
 * It follows the real engine's rules with the same numbers (packages/core: DEFAULT_RETRY_POLICY,
 * DEFAULT_CIRCUIT, the worker's 10 s request timeout), but nothing here touches the API or MongoDB.
 * Pure functions over plain state: the page drives `tick` from requestAnimationFrame, and the unit
 * tests drive it with a fake clock and a fixed random source.
 */

/** Mirrors DEFAULT_RETRY_POLICY in packages/core/src/backoff.ts. */
export const SIM_RETRY = { baseMs: 2_000, capMs: 60_000, maxAttempts: 8, minMs: 250 };
/** Mirrors DEFAULT_CIRCUIT in packages/core/src/engine/circuit.ts. */
export const SIM_CIRCUIT = { failureThreshold: 5, cooldownMs: 30_000, deferMs: 2_000 };
/** Mirrors the worker's REQUEST_TIMEOUT_MS default. */
export const SIM_TIMEOUT_MS = 10_000;
export const SIM_WORKERS = 2;

export type ReceiverMode = 'healthy' | 'failing' | 'timeout' | 'flaky';
export type SimStatus = 'pending' | 'in_flight' | 'retrying' | 'succeeded' | 'dead';
export type CircuitState = 'closed' | 'open' | 'half_open';
export type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'muted';

export interface SimAttempt {
  n: number;
  worker: number;
  startedAt: number;
  endsAt: number;
  /** Decided when the request is sent; revealed when it ends. */
  outcome: 'ok' | 'error' | 'timeout';
  statusCode: number | null;
  done: boolean;
}

export interface SimDelivery {
  id: string;
  type: string;
  key: string;
  createdAt: number;
  status: SimStatus;
  attempts: SimAttempt[];
  /** Attempts in the current run; replay resets it, like the real engine. */
  attemptCount: number;
  nextAttemptAt: number;
  /** Waiting on an open circuit, which doesn't use up an attempt. */
  deferred: boolean;
  probe: boolean;
}

export interface SimLog {
  id: number;
  at: number;
  tone: Tone;
  text: string;
}

export interface SimState {
  now: number;
  mode: ReceiverMode;
  deliveries: SimDelivery[];
  circuit: { state: CircuitState; failures: number; openUntil: number; probing: boolean };
  /** The delivery id each worker is sending, or null when idle. */
  workers: (string | null)[];
  log: SimLog[];
  /** Idempotency-Key → event id, so a repeated key returns the original event. */
  keys: Record<string, string>;
  seq: number;
  logSeq: number;
}

const MAX_DELIVERIES = 40;
const MAX_LOG = 60;

export function createSim(mode: ReceiverMode = 'healthy'): SimState {
  return {
    now: 0,
    mode,
    deliveries: [],
    circuit: { state: 'closed', failures: 0, openUntil: 0, probing: false },
    workers: Array.from({ length: SIM_WORKERS }, () => null),
    log: [],
    keys: {},
    seq: 0,
    logSeq: 0,
  };
}

/** Full-jitter exponential backoff, as in packages/core/src/backoff.ts. */
export function simBackoff(attempt: number, random: () => number): number {
  const exp = Math.min(SIM_RETRY.capMs, SIM_RETRY.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.max(SIM_RETRY.minMs, Math.floor(random() * exp));
}

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function log(s: SimState, tone: Tone, text: string, at = s.now) {
  s.log.unshift({ id: ++s.logSeq, at, tone, text });
  if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
}

function clone(s: SimState): SimState {
  return structuredClone(s);
}

export function setMode(state: SimState, mode: ReceiverMode): SimState {
  if (state.mode === mode) return state;
  const s = clone(state);
  s.mode = mode;
  const label = { healthy: '200 OK', failing: '500 errors', timeout: 'timeouts', flaky: '50% 500 errors' }[mode];
  log(s, mode === 'healthy' ? 'ok' : 'warn', `Receiver switched to ${label}`);
  return s;
}

/** POST /v1/events. A repeated Idempotency-Key returns the original event and queues nothing. */
export function send(state: SimState, type: string, key?: string): SimState {
  const s = clone(state);
  const idemKey = key ?? `key_${s.seq + 1}`;
  const existing = s.keys[idemKey];
  if (existing) {
    log(s, 'info', `POST /v1/events → 202, same Idempotency-Key: returned ${existing}, nothing new queued`);
    return s;
  }
  const id = `evt_${String(++s.seq).padStart(3, '0')}`;
  s.keys[idemKey] = id;
  s.deliveries.unshift({
    id,
    type,
    key: idemKey,
    createdAt: s.now,
    status: 'pending',
    attempts: [],
    attemptCount: 0,
    nextAttemptAt: s.now,
    deferred: false,
    probe: false,
  });
  // Never drop a delivery a worker is still holding.
  for (let i = s.deliveries.length - 1; i >= 0 && s.deliveries.length > MAX_DELIVERIES; i--) {
    if (s.deliveries[i]!.status !== 'in_flight') s.deliveries.splice(i, 1);
  }
  log(s, 'muted', `POST /v1/events → 202 Accepted · ${id} ${type} queued`);
  return s;
}

/** Dead letters back to pending with a fresh attempt budget, like POST /v1/deliveries/replay. */
export function replayDead(state: SimState): SimState {
  const dead = state.deliveries.filter((d) => d.status === 'dead');
  if (dead.length === 0) return state;
  const s = clone(state);
  for (const d of s.deliveries) {
    if (d.status === 'dead') {
      d.status = 'pending';
      d.attemptCount = 0;
      d.nextAttemptAt = s.now;
      d.deferred = false;
    }
  }
  log(s, 'info', `Replayed ${dead.length} dead letter${dead.length === 1 ? '' : 's'}`);
  return s;
}

function decide(mode: ReceiverMode, random: () => number): { outcome: SimAttempt['outcome']; latency: number; code: number | null } {
  const latency = 80 + Math.floor(random() * 160);
  if (mode === 'timeout') return { outcome: 'timeout', latency: SIM_TIMEOUT_MS, code: null };
  if (mode === 'failing') return { outcome: 'error', latency, code: 500 };
  if (mode === 'flaky') return random() < 0.5 ? { outcome: 'ok', latency, code: 200 } : { outcome: 'error', latency, code: 500 };
  return { outcome: 'ok', latency, code: 200 };
}

function finish(s: SimState, d: SimDelivery, a: SimAttempt, random: () => number) {
  a.done = true;
  s.workers[a.worker] = null;
  const c = s.circuit;
  const at = a.endsAt;
  if (a.outcome === 'ok') {
    d.status = 'succeeded';
    if (d.probe) log(s, 'ok', `Probe ${d.id} succeeded: circuit closed`, at);
    c.state = 'closed';
    c.failures = 0;
    c.probing = false;
    d.probe = false;
    log(s, 'ok', `w${a.worker + 1} → ${d.id}: 200 OK on attempt ${a.n}`, at);
    return;
  }

  const why = a.outcome === 'timeout' ? `timed out after ${seconds(SIM_TIMEOUT_MS)}` : `${a.statusCode}`;
  c.failures += 1;
  if (d.probe) {
    c.state = 'open';
    c.openUntil = at + SIM_CIRCUIT.cooldownMs;
    c.probing = false;
    d.probe = false;
    log(s, 'bad', `Probe ${d.id} failed: circuit open again for ${seconds(SIM_CIRCUIT.cooldownMs)}`, at);
  } else if (c.state === 'closed' && c.failures >= SIM_CIRCUIT.failureThreshold) {
    c.state = 'open';
    c.openUntil = at + SIM_CIRCUIT.cooldownMs;
    log(s, 'bad', `${c.failures} failures in a row: circuit open for ${seconds(SIM_CIRCUIT.cooldownMs)}`, at);
  }

  if (d.attemptCount < SIM_RETRY.maxAttempts) {
    const delay = simBackoff(d.attemptCount, random);
    d.status = 'retrying';
    d.nextAttemptAt = at + delay;
    log(s, 'warn', `w${a.worker + 1} → ${d.id}: ${why} · retry ${d.attemptCount + 1}/${SIM_RETRY.maxAttempts} in ${seconds(delay)}`, at);
  } else {
    d.status = 'dead';
    log(s, 'bad', `${d.id}: ${why} on attempt ${a.n} of ${SIM_RETRY.maxAttempts} → dead letter`, at);
  }
}

/** Circuit check before sending. Deferring doesn't use up an attempt. */
function admit(s: SimState, d: SimDelivery): boolean {
  const c = s.circuit;
  if (c.state === 'closed') return true;
  if (c.state === 'open' && s.now >= c.openUntil) {
    c.state = 'half_open';
    c.probing = true;
    d.probe = true;
    log(s, 'info', `Cooldown over: ${d.id} goes out as the probe`);
    return true;
  }
  if (!d.deferred) log(s, 'muted', `${d.id} waits: circuit ${c.state === 'open' ? 'open' : 'probing'}, no attempt used`);
  d.deferred = true;
  d.nextAttemptAt = s.now + SIM_CIRCUIT.deferMs;
  return false;
}

/**
 * Advance the model to `now`: finish requests that have ended, then let idle workers claim the
 * oldest due delivery. Callers should keep steps short (the page caps each frame), so ordering
 * within a step doesn't matter.
 */
export function tick(state: SimState, now: number, random: () => number = Math.random): SimState {
  if (now <= state.now) return state;
  const s = clone(state);
  s.now = now;

  const ending = s.deliveries
    .flatMap((d) => d.attempts.filter((a) => !a.done && a.endsAt <= now).map((a) => ({ d, a })))
    .sort((x, y) => x.a.endsAt - y.a.endsAt);
  for (const { d, a } of ending) finish(s, d, a, random);

  for (let w = 0; w < s.workers.length; w++) {
    if (s.workers[w] !== null) continue;
    // Oldest due first. Re-sorted each time because a deferral moves a delivery back.
    for (;;) {
      const next = s.deliveries
        .filter((d) => (d.status === 'pending' || d.status === 'retrying') && d.nextAttemptAt <= now)
        .sort((x, y) => x.nextAttemptAt - y.nextAttemptAt || x.createdAt - y.createdAt)[0];
      if (!next) break;
      if (!admit(s, next)) continue;
      const { outcome, latency, code } = decide(s.mode, random);
      next.attemptCount += 1;
      next.status = 'in_flight';
      next.deferred = false;
      next.attempts.push({
        n: next.attempts.length + 1,
        worker: w,
        startedAt: now,
        endsAt: now + latency,
        outcome,
        statusCode: code,
        done: false,
      });
      s.workers[w] = next.id;
      break;
    }
  }
  return s;
}

export interface SimCounts {
  queued: number;
  inFlight: number;
  retrying: number;
  succeeded: number;
  dead: number;
  attempts: number;
}

export function counts(s: SimState): SimCounts {
  const c: SimCounts = { queued: 0, inFlight: 0, retrying: 0, succeeded: 0, dead: 0, attempts: 0 };
  for (const d of s.deliveries) {
    c.attempts += d.attempts.length;
    if (d.status === 'pending') c.queued++;
    else if (d.status === 'in_flight') c.inFlight++;
    else if (d.status === 'retrying') c.retrying++;
    else if (d.status === 'succeeded') c.succeeded++;
    else c.dead++;
  }
  return c;
}
