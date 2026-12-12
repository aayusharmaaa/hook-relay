import { Endpoint } from '../models/endpoint.js';

/**
 * Per-endpoint circuit breaker.
 *
 *   closed     normal sending
 *   open       N consecutive failures: stop sending until openUntil, without spending retry attempts
 *   half_open  cooldown over: exactly one "probe" delivery is let through.
 *              success closes the circuit, failure opens it again
 *
 * It stops one dead receiver from burning every delivery's retry budget and tying up workers.
 */
export interface CircuitConfig {
  failureThreshold: number;
  cooldownMs: number;
}

export const DEFAULT_CIRCUIT: CircuitConfig = { failureThreshold: 5, cooldownMs: 30_000 };

export type CircuitDecision =
  | { allow: true; probe: boolean }
  | { allow: false; retryAt: Date };

/** Called before sending. May atomically move open -> half_open and make this delivery the probe. */
export async function checkCircuit(endpointId: string, now: Date = new Date()): Promise<CircuitDecision> {
  const ep = await Endpoint.findById(endpointId, { circuit: 1 }).lean();
  const circuit = ep?.circuit;
  if (!circuit || circuit.state === 'closed') return { allow: true, probe: false };

  if (circuit.state === 'open') {
    if (circuit.openUntil && circuit.openUntil > now) return { allow: false, retryAt: circuit.openUntil };
    // Cooldown is over. Only one worker wins this update and becomes the probe.
    const won = await Endpoint.updateOne(
      { _id: endpointId, 'circuit.state': 'open', 'circuit.openUntil': { $lte: now } },
      { $set: { 'circuit.state': 'half_open' } },
    );
    if (won.modifiedCount === 1) return { allow: true, probe: true };
  }
  // half_open, and another delivery is already probing: check back shortly.
  return { allow: false, retryAt: new Date(now.getTime() + 2_000) };
}

export async function recordEndpointSuccess(endpointId: string): Promise<void> {
  await Endpoint.updateOne(
    { _id: endpointId },
    { $set: { 'circuit.state': 'closed', 'circuit.failures': 0, 'circuit.openUntil': null } },
  );
}

export async function recordEndpointFailure(
  endpointId: string,
  config: CircuitConfig = DEFAULT_CIRCUIT,
  wasProbe = false,
  now: Date = new Date(),
): Promise<void> {
  const ep = await Endpoint.findOneAndUpdate(
    { _id: endpointId },
    { $inc: { 'circuit.failures': 1 } },
    { new: true, projection: { circuit: 1 } },
  ).lean();
  if (!ep) return;
  if (wasProbe || (ep.circuit?.failures ?? 0) >= config.failureThreshold) {
    await Endpoint.updateOne(
      { _id: endpointId },
      { $set: { 'circuit.state': 'open', 'circuit.openUntil': new Date(now.getTime() + config.cooldownMs) } },
    );
  }
}
