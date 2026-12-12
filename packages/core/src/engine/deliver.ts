import { backoffDelayMs, parseRetryAfter, type RetryPolicy } from '../backoff.js';
import { classifyError, classifyStatus, countsAsEndpointFailure, type AttemptOutcome } from '../classify.js';
import { Attempt, MAX_STORED_BODY_BYTES } from '../models/attempt.js';
import { Delivery, type DeliveryDoc } from '../models/delivery.js';
import { Endpoint, activeSecrets } from '../models/endpoint.js';
import { Event, type EventDoc } from '../models/event.js';
import { buildSignedHeaders } from '../signing.js';
import { SsrfError, assertSafeUrl, type UrlGuardOptions } from '../ssrf.js';
import { checkCircuit, recordEndpointFailure, recordEndpointSuccess, type CircuitConfig } from './circuit.js';

export interface DeliveryContext {
  workerId: string;
  retryPolicy: RetryPolicy;
  circuit: CircuitConfig;
  requestTimeoutMs: number;
  urlGuard: UrlGuardOptions;
  /** How long to wait before re-checking a paused endpoint. */
  pausedRecheckMs?: number;
  fetch?: typeof fetch;
  random?: () => number;
}

export type ProcessResult =
  | 'succeeded'
  | 'retrying'
  | 'dead'
  | 'deferred_paused'
  | 'deferred_circuit'
  | 'lease_lost';

interface HttpResult {
  status: number | null;
  headers: Record<string, string>;
  body: string | null;
  error: string | null;
  durationMs: number;
  retryAfterMs: number | null;
}

/** The JSON body every receiver gets. */
export function buildPayload(event: Pick<EventDoc, '_id' | 'type' | 'payload'> & { createdAt: Date }): string {
  return JSON.stringify({
    id: event._id,
    type: event.type,
    createdAt: new Date(event.createdAt).toISOString(),
    data: event.payload,
  });
}

/**
 * Runs one claimed delivery to completion: send, record the attempt, decide what happens next.
 * Every write back to the delivery is filtered on leaseOwner, so a worker whose lease expired
 * (and whose job another worker took over) can never overwrite the new owner's result.
 */
export async function processDelivery(delivery: DeliveryDoc, ctx: DeliveryContext): Promise<ProcessResult> {
  const now = new Date();
  const [endpoint, event] = await Promise.all([
    Endpoint.findById(delivery.endpointId).select('+secrets').lean(),
    Event.findById(delivery.eventId).lean<EventDoc>(),
  ]);

  if (!endpoint || !event) {
    return finish(delivery, ctx, 'dead', { lastError: !endpoint ? 'Endpoint was deleted' : 'Event was deleted' });
  }
  if (endpoint.status === 'disabled') {
    return finish(delivery, ctx, 'dead', { lastError: `Endpoint disabled: ${endpoint.disabledReason ?? 'by user'}` });
  }
  if (endpoint.status === 'paused') {
    const released = await release(delivery, ctx, new Date(now.getTime() + (ctx.pausedRecheckMs ?? 5_000)));
    return released ? 'deferred_paused' : 'lease_lost';
  }

  const circuit = await checkCircuit(endpoint._id, now);
  if (!circuit.allow) {
    // An open circuit postpones the delivery without spending one of its attempts.
    const released = await release(delivery, ctx, circuit.retryAt, 'Circuit open: endpoint is failing, sending paused');
    return released ? 'deferred_circuit' : 'lease_lost';
  }

  const body = buildPayload(event);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'HookRelay/1.0 (+https://github.com/hookrelay)',
    ...buildSignedHeaders(activeSecrets(endpoint.secrets, now), event._id, body, now),
  };

  let result: HttpResult;
  let outcome: AttemptOutcome;
  try {
    await assertSafeUrl(endpoint.url, ctx.urlGuard);
    result = await send(endpoint.url, headers, body, ctx);
    outcome = result.status === null ? classifyError() : classifyStatus(result.status);
  } catch (err) {
    if (!(err instanceof SsrfError)) throw err;
    result = { status: null, headers: {}, body: null, error: `Blocked: ${err.message}`, durationMs: 0, retryAfterMs: null };
    outcome = 'fail';
  }

  const n = delivery.totalAttempts + 1;
  const attemptCount = delivery.attemptCount + 1;
  await Attempt.create({
    projectId: delivery.projectId,
    deliveryId: delivery._id,
    eventId: delivery.eventId,
    endpointId: delivery.endpointId,
    n,
    url: endpoint.url,
    requestHeaders: headers,
    responseStatus: result.status,
    responseHeaders: result.headers,
    responseBody: result.body,
    durationMs: result.durationMs,
    error: result.error,
    outcome,
    workerId: ctx.workerId,
    at: now,
  });

  if (outcome === 'success') {
    await recordEndpointSuccess(endpoint._id);
  } else if (countsAsEndpointFailure(outcome)) {
    await recordEndpointFailure(endpoint._id, ctx.circuit, circuit.probe);
  } else if (circuit.probe) {
    // A non-retryable answer still proves the receiver is up: don't leave the circuit half-open.
    await recordEndpointSuccess(endpoint._id);
  }

  if (outcome === 'gone') {
    await Endpoint.updateOne(
      { _id: endpoint._id },
      { $set: { status: 'disabled', disabledReason: 'Receiver returned 410 Gone' } },
    );
  }

  const common = {
    attemptCount,
    totalAttempts: n,
    lastStatusCode: result.status,
    lastError: outcome === 'success' ? null : (result.error ?? `HTTP ${result.status}`),
  };

  if (outcome === 'success') return finish(delivery, ctx, 'succeeded', common);
  if (outcome === 'retry' && attemptCount < ctx.retryPolicy.maxAttempts) {
    const delay = result.retryAfterMs ?? backoffDelayMs(attemptCount, ctx.retryPolicy, ctx.random);
    return finish(delivery, ctx, 'retrying', { ...common, nextAttemptAt: new Date(Date.now() + delay) });
  }
  if (outcome === 'retry') {
    common.lastError = `${common.lastError} (gave up after ${attemptCount} attempts)`;
  }
  return finish(delivery, ctx, 'dead', common);
}

async function send(url: string, headers: Record<string, string>, body: string, ctx: DeliveryContext): Promise<HttpResult> {
  const doFetch = ctx.fetch ?? fetch;
  const started = performance.now();
  try {
    const res = await doFetch(url, {
      method: 'POST',
      headers,
      body,
      // Following redirects would let a receiver bounce us to an internal address after the SSRF check.
      redirect: 'manual',
      signal: AbortSignal.timeout(ctx.requestTimeoutMs),
    });
    const text = await readCapped(res, MAX_STORED_BODY_BYTES);
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    return {
      status: res.status,
      headers: responseHeaders,
      body: text,
      error: null,
      durationMs: Math.round(performance.now() - started),
      retryAfterMs: res.status === 429 || res.status === 503 ? parseRetryAfter(res.headers.get('retry-after')) : null,
    };
  } catch (err) {
    return {
      status: null,
      headers: {},
      body: null,
      error: describeNetworkError(err, ctx.requestTimeoutMs),
      durationMs: Math.round(performance.now() - started),
      retryAfterMs: null,
    };
  }
}

/** Reads at most `limit` bytes of the response, then stops, so a huge response can't exhaust memory. */
async function readCapped(res: Response, limit: number): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
    if (size >= limit) truncated = true;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const text = Buffer.concat(chunks).subarray(0, limit).toString('utf8');
  return truncated ? `${text}… [truncated]` : text;
}

function describeNetworkError(err: unknown, timeoutMs: number): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return `Timed out after ${timeoutMs / 1000}s`;
    const code = (err.cause as { code?: string } | undefined)?.code;
    if (code) return `Connection failed: ${code}`;
    return err.message;
  }
  return 'Unknown network error';
}

async function finish(
  delivery: DeliveryDoc,
  ctx: DeliveryContext,
  status: 'succeeded' | 'retrying' | 'dead',
  fields: Record<string, unknown>,
): Promise<ProcessResult> {
  const res = await Delivery.updateOne(
    { _id: delivery._id, leaseOwner: ctx.workerId, status: 'in_flight' },
    {
      $set: {
        ...fields,
        status,
        leaseOwner: null,
        leaseUntil: null,
        completedAt: status === 'retrying' ? null : new Date(),
      },
    },
  );
  return res.modifiedCount === 1 ? status : 'lease_lost';
}

/** Hands a claimed delivery back to the queue without counting an attempt. */
async function release(delivery: DeliveryDoc, ctx: DeliveryContext, nextAttemptAt: Date, reason?: string): Promise<boolean> {
  const res = await Delivery.updateOne(
    { _id: delivery._id, leaseOwner: ctx.workerId, status: 'in_flight' },
    {
      $set: {
        status: delivery.attemptCount > 0 ? 'retrying' : 'pending',
        nextAttemptAt,
        leaseOwner: null,
        leaseUntil: null,
        ...(reason ? { lastError: reason } : {}),
      },
    },
  );
  return res.modifiedCount === 1;
}
