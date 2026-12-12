import { describe, expect, it } from 'vitest';
import {
  SIM_CIRCUIT,
  SIM_RETRY,
  counts,
  createSim,
  replayDead,
  send,
  setMode,
  simBackoff,
  tick,
  type ReceiverMode,
  type SimState,
} from '../../src/lib/simulator';

/** Same random value every time, so backoff delays are predictable. */
const half = () => 0.5;

/** Advance in 100 ms steps, as the page does in short frames. */
function runFor(s: SimState, ms: number, random = half): SimState {
  const end = s.now + ms;
  while (s.now < end) s = tick(s, Math.min(end, s.now + 100), random);
  return s;
}

const start = (mode: ReceiverMode = 'healthy') => createSim(mode);

describe('simulator: delivery', () => {
  it('a healthy receiver gets the event on the first attempt', () => {
    const s = runFor(send(start(), 'payment.succeeded'), 1_000);
    expect(s.deliveries[0]).toMatchObject({ status: 'succeeded', attemptCount: 1 });
    expect(counts(s)).toMatchObject({ succeeded: 1, attempts: 1 });
  });

  it('a repeated Idempotency-Key queues nothing new', () => {
    let s = send(start(), 'payment.succeeded', 'order-1');
    s = send(s, 'payment.succeeded', 'order-1');
    expect(s.deliveries).toHaveLength(1);
    expect(s.log[0]!.text).toContain('same Idempotency-Key');
  });

  it('two workers never send the same delivery at once', () => {
    let s = start();
    for (let i = 0; i < 6; i++) s = send(s, 'invoice.paid');
    s = tick(s, 1, half);
    const busy = s.workers.filter((w) => w !== null);
    expect(busy).toHaveLength(2);
    expect(new Set(busy).size).toBe(2);
    expect(counts(s)).toMatchObject({ inFlight: 2, queued: 4 });
  });
});

describe('simulator: retries and dead letters', () => {
  it('backoff grows exponentially, is capped, and never drops below the minimum', () => {
    expect(simBackoff(1, () => 1)).toBe(SIM_RETRY.baseMs);
    expect(simBackoff(3, () => 1)).toBe(SIM_RETRY.baseMs * 4);
    expect(simBackoff(20, () => 1)).toBe(SIM_RETRY.capMs);
    expect(simBackoff(1, () => 0)).toBe(SIM_RETRY.minMs);
  });

  it('a failing receiver is retried, then the delivery becomes a dead letter after the last attempt', () => {
    // Long cooldown runs: the circuit opens on the way, which delays but never spends attempts.
    const s = runFor(send(start('failing'), 'payment.failed'), 10 * 60_000);
    const d = s.deliveries[0]!;
    expect(d.status).toBe('dead');
    expect(d.attemptCount).toBe(SIM_RETRY.maxAttempts);
    expect(d.attempts).toHaveLength(SIM_RETRY.maxAttempts);
  });

  it('a retry is scheduled after the backoff delay, not immediately', () => {
    const s = runFor(send(start('failing'), 'payment.failed'), 1_000);
    const d = s.deliveries[0]!;
    expect(d.status).toBe('retrying');
    // Attempt 1 failed; with random = 0.5 the delay is half of base * 2^0.
    expect(d.nextAttemptAt - d.attempts[0]!.endsAt).toBe(SIM_RETRY.baseMs / 2);
  });

  it('replay puts dead letters back with a fresh attempt budget', () => {
    let s = runFor(send(start('failing'), 'payment.failed'), 10 * 60_000);
    s = setMode(s, 'healthy');
    s = replayDead(s);
    expect(s.deliveries[0]).toMatchObject({ status: 'pending', attemptCount: 0 });
    s = runFor(s, 40_000);
    expect(s.deliveries[0]!.status).toBe('succeeded');
    expect(s.deliveries[0]!.attempts.length).toBe(SIM_RETRY.maxAttempts + 1);
  });
});

describe('simulator: circuit breaker', () => {
  function openCircuit() {
    let s = start('failing');
    for (let i = 0; i < SIM_CIRCUIT.failureThreshold; i++) s = send(s, 'order.created');
    return runFor(s, 1_000);
  }

  it(`opens after ${SIM_CIRCUIT.failureThreshold} consecutive failures`, () => {
    const s = openCircuit();
    expect(s.circuit.state).toBe('open');
    expect(s.circuit.openUntil).toBeGreaterThan(s.now);
  });

  it('while open, due deliveries wait without using an attempt', () => {
    let s = openCircuit();
    const before = s.deliveries.map((d) => d.attemptCount);
    s = runFor(s, 10_000);
    expect(s.deliveries.map((d) => d.attemptCount)).toEqual(before);
    expect(s.deliveries.some((d) => d.deferred)).toBe(true);
  });

  it('after the cooldown one probe goes out, and a success closes the circuit', () => {
    let s = setMode(openCircuit(), 'healthy');
    s = runFor(s, SIM_CIRCUIT.cooldownMs + 3_000);
    expect(s.log.some((l) => l.text.includes('goes out as the probe'))).toBe(true);
    expect(s.circuit.state).toBe('closed');
  });

  it('a failed probe opens the circuit again', () => {
    let s = openCircuit();
    s = runFor(s, SIM_CIRCUIT.cooldownMs + 3_000);
    expect(s.log.some((l) => l.text.includes('Probe') && l.text.includes('failed'))).toBe(true);
    expect(s.circuit.state).toBe('open');
  });
});
