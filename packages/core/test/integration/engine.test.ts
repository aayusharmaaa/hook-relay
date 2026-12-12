import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Attempt,
  Delivery,
  Endpoint,
  Event,
  PROBE_TIMEOUT_MS,
  checkCircuit,
  claimNext,
  generateSecret,
  ingestEvent,
  processDelivery,
  replayDeliveries,
  verify,
  type DeliveryContext,
} from '../../src/index.js';
import { useTestDb } from '../helpers/db.js';
import { startTestReceiver } from '../helpers/receiver.js';

useTestDb();

let receiver: Awaited<ReturnType<typeof startTestReceiver>>;
beforeAll(async () => {
  receiver = await startTestReceiver();
});
afterAll(async () => {
  await receiver.close();
});

const PROJECT = 'usr_test';

function ctx(overrides: Partial<DeliveryContext> = {}): DeliveryContext {
  return {
    workerId: 'worker-a',
    retryPolicy: { baseMs: 10, capMs: 50, maxAttempts: 3, minMs: 1 },
    circuit: { failureThreshold: 100, cooldownMs: 60_000 },
    requestTimeoutMs: 2_000,
    urlGuard: { allowedPrivateHosts: ['127.0.0.1'] },
    ...overrides,
  };
}

async function createEndpoint(overrides: Record<string, unknown> = {}) {
  const secret = generateSecret();
  const ep = await Endpoint.create({
    projectId: PROJECT,
    url: receiver.url,
    eventTypes: ['*'],
    secrets: [{ value: secret, createdAt: new Date(), expiresAt: null }],
    ...overrides,
  });
  return { ep, secret };
}

async function ingest(key = 'key-1', type = 'payment.succeeded') {
  return ingestEvent({ projectId: PROJECT, idempotencyKey: key, type, payload: { amount: 4200 } });
}

/** Claims and processes until the delivery reaches a final state, making it due each time. */
async function runToCompletion(deliveryId: string, context = ctx()) {
  for (let i = 0; i < 20; i++) {
    await Delivery.updateOne(
      { _id: deliveryId, status: { $in: ['pending', 'retrying'] } },
      { $set: { nextAttemptAt: new Date(0) } },
    );
    const job = await claimNext(context.workerId, 30_000);
    if (!job) break;
    await processDelivery(job, context);
    const d = await Delivery.findById(deliveryId).lean();
    if (d && ['succeeded', 'dead'].includes(d.status)) return d;
  }
  return Delivery.findById(deliveryId).lean();
}

describe('ingest', () => {
  it('fans an event out to every matching endpoint', async () => {
    await createEndpoint({ eventTypes: ['payment.*'] });
    await createEndpoint({ eventTypes: ['invoice.paid'] });
    await createEndpoint({ eventTypes: ['*'] });

    const result = await ingest();
    expect(result.created).toBe(true);
    expect(result.deliveries).toBe(2);
  });

  it('is idempotent: the same key twice creates one event and one set of deliveries', async () => {
    await createEndpoint();
    const first = await ingest('same-key');
    const second = await ingest('same-key');

    expect(second.created).toBe(false);
    expect(second.event._id).toBe(first.event._id);
    expect(await Event.countDocuments()).toBe(1);
    expect(await Delivery.countDocuments()).toBe(1);
  });

  it('rejects reuse of a key with a different body', async () => {
    await ingest('reused', 'payment.succeeded');
    await expect(ingest('reused', 'payment.failed')).rejects.toThrow(/different request body/);
  });

  it('repairs a fan-out interrupted between the event write and the delivery write', async () => {
    const { ep } = await createEndpoint();
    const first = await ingest('crash-key');
    await Delivery.deleteMany({}); // simulate a crash right after the event was stored

    const retry = await ingest('crash-key');
    expect(retry.created).toBe(false);
    expect(await Delivery.countDocuments({ eventId: first.event._id, endpointId: ep._id })).toBe(1);
  });
});

describe('claiming', () => {
  it('lets exactly one of many racing workers claim a delivery', async () => {
    await createEndpoint();
    await ingest();

    const claims = await Promise.all(Array.from({ length: 10 }, (_, i) => claimNext(`worker-${i}`, 30_000)));
    const winners = claims.filter(Boolean);
    expect(winners).toHaveLength(1);
  });

  it('gives each racing worker a different delivery when there are several', async () => {
    await createEndpoint();
    for (let i = 0; i < 5; i++) await ingest(`k-${i}`);

    const claims = await Promise.all(Array.from({ length: 5 }, (_, i) => claimNext(`worker-${i}`, 30_000)));
    const ids = claims.map((c) => c?._id);
    expect(new Set(ids).size).toBe(5);
  });

  it('does not claim deliveries that are not due yet', async () => {
    await createEndpoint();
    const { event } = await ingest();
    await Delivery.updateOne({ eventId: event._id }, { $set: { nextAttemptAt: new Date(Date.now() + 60_000) } });
    expect(await claimNext('worker-a', 30_000)).toBeNull();
  });

  it('recovers a delivery whose worker crashed, once the lease expires', async () => {
    await createEndpoint();
    await ingest();

    const crashed = await claimNext('worker-crashed', 1_000);
    expect(crashed).not.toBeNull();
    expect(await claimNext('worker-b', 30_000)).toBeNull(); // lease still valid

    const later = new Date(Date.now() + 2_000);
    const recovered = await claimNext('worker-b', 30_000, later);
    expect(recovered?._id).toBe(crashed?._id);
    expect(recovered?.leaseOwner).toBe('worker-b');
  });

  it("stops a worker whose lease expired from overwriting the new owner's result", async () => {
    await createEndpoint();
    receiver.respondWith(() => ({ status: 200 }));
    await ingest();

    const stale = await claimNext('worker-slow', 1_000);
    await claimNext('worker-fast', 30_000, new Date(Date.now() + 2_000));
    const result = await processDelivery(stale!, ctx({ workerId: 'worker-slow' }));
    expect(result).toBe('lease_lost');
    expect((await Delivery.findById(stale!._id).lean())?.leaseOwner).toBe('worker-fast');
  });
});

describe('delivery', () => {
  it('sends a correctly signed request and records the attempt', async () => {
    const { secret } = await createEndpoint();
    receiver.respondWith(() => ({ status: 200 }));
    receiver.received.length = 0;
    const { event } = await ingest();
    const delivery = await Delivery.findOne({ eventId: event._id }).lean();

    const final = await runToCompletion(delivery!._id);
    expect(final?.status).toBe('succeeded');

    const req = receiver.received.at(-1)!;
    expect(req.headers['webhook-id']).toBe(event._id);
    const check = verify(
      secret,
      {
        id: req.headers['webhook-id'] as string,
        timestamp: req.headers['webhook-timestamp'] as string,
        signature: req.headers['webhook-signature'] as string,
      },
      req.body,
    );
    expect(check.ok).toBe(true);
    expect(JSON.parse(req.body)).toMatchObject({ id: event._id, type: 'payment.succeeded', data: { amount: 4200 } });

    const attempts = await Attempt.find({ deliveryId: delivery!._id }).lean();
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ n: 1, responseStatus: 200, outcome: 'success' });
  });

  it('retries 500s with backoff, then dead-letters after max attempts', async () => {
    await createEndpoint();
    receiver.respondWith(() => ({ status: 500 }));
    const { event } = await ingest();
    const delivery = await Delivery.findOne({ eventId: event._id }).lean();

    const final = await runToCompletion(delivery!._id);
    expect(final?.status).toBe('dead');
    expect(final?.attemptCount).toBe(3);
    expect(final?.lastError).toMatch(/gave up after 3 attempts/);
    expect(await Attempt.countDocuments({ deliveryId: delivery!._id, outcome: 'retry' })).toBe(3);
  });

  it('succeeds on a later attempt once the receiver recovers', async () => {
    await createEndpoint();
    let calls = 0;
    receiver.respondWith(() => ({ status: ++calls < 3 ? 503 : 200 }));
    const { event } = await ingest();
    const delivery = await Delivery.findOne({ eventId: event._id }).lean();

    const final = await runToCompletion(delivery!._id, ctx({ retryPolicy: { baseMs: 10, capMs: 50, maxAttempts: 5, minMs: 1 } }));
    expect(final?.status).toBe('succeeded');
    expect(final?.totalAttempts).toBe(3);
  });

  it('does not retry a 400: the request itself is wrong', async () => {
    await createEndpoint();
    receiver.respondWith(() => ({ status: 400 }));
    const { event } = await ingest();
    const delivery = await Delivery.findOne({ eventId: event._id }).lean();

    const final = await runToCompletion(delivery!._id);
    expect(final?.status).toBe('dead');
    expect(final?.attemptCount).toBe(1);
  });

  it('honours Retry-After on 429', async () => {
    await createEndpoint();
    receiver.respondWith(() => ({ status: 429, headers: { 'retry-after': '120' } }));
    const { event } = await ingest();
    const job = await claimNext('worker-a', 30_000);
    const before = Date.now();
    await processDelivery(job!, ctx());

    const d = await Delivery.findOne({ eventId: event._id }).lean();
    expect(d?.status).toBe('retrying');
    expect(d!.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(119_000);
  });

  it('treats a slow receiver as a timeout and retries', async () => {
    await createEndpoint();
    receiver.respondWith(() => ({ status: 200, delayMs: 1_500 }));
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    const result = await processDelivery(job!, ctx({ requestTimeoutMs: 300 }));

    expect(result).toBe('retrying');
    const attempt = await Attempt.findOne({ deliveryId: job!._id }).lean();
    expect(attempt?.error).toMatch(/Timed out/);
  });

  it('disables the endpoint when the receiver answers 410 Gone', async () => {
    const { ep } = await createEndpoint();
    receiver.respondWith(() => ({ status: 410 }));
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await processDelivery(job!, ctx())).toBe('dead');
    expect((await Endpoint.findById(ep._id).lean())?.status).toBe('disabled');
  });

  it('refuses to call a private address at send time (SSRF)', async () => {
    await createEndpoint({ url: 'http://10.0.0.1/hook' });
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await processDelivery(job!, ctx({ urlGuard: { allowHttp: true } }))).toBe('dead');
    const attempt = await Attempt.findOne({ deliveryId: job!._id }).lean();
    expect(attempt?.error).toMatch(/Blocked/);
  });

  it('holds deliveries for a paused endpoint without spending attempts', async () => {
    await createEndpoint({ status: 'paused' });
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await processDelivery(job!, ctx())).toBe('deferred_paused');
    const d = await Delivery.findById(job!._id).lean();
    expect(d).toMatchObject({ status: 'pending', attemptCount: 0, leaseOwner: null });
  });
});

describe('circuit breaker', () => {
  it('opens after repeated failures and then defers without spending attempts', async () => {
    const { ep } = await createEndpoint();
    receiver.respondWith(() => ({ status: 500 }));
    const breaker = ctx({
      circuit: { failureThreshold: 2, cooldownMs: 60_000 },
      retryPolicy: { baseMs: 1, capMs: 1, maxAttempts: 10, minMs: 1 },
    });

    for (let i = 0; i < 3; i++) await ingest(`cb-${i}`);
    for (let i = 0; i < 2; i++) {
      const job = await claimNext('worker-a', 30_000);
      await processDelivery(job!, breaker);
    }
    expect((await Endpoint.findById(ep._id).lean())?.circuit?.state).toBe('open');

    const third = await Delivery.findOne({ attemptCount: 0, status: 'pending' }).lean();
    await Delivery.updateMany({}, { $set: { nextAttemptAt: new Date(0) } });
    const job = await claimNext('worker-a', 30_000);
    const result = await processDelivery(job!, breaker);
    expect(result).toBe('deferred_circuit');
    expect((await Delivery.findById(job!._id).lean())?.attemptCount).toBe(job!.attemptCount);
    expect(third).not.toBeNull();
  });

  it('lets one probe through after cooldown and closes on success', async () => {
    const { ep } = await createEndpoint();
    await Endpoint.updateOne(
      { _id: ep._id },
      { $set: { 'circuit.state': 'open', 'circuit.failures': 5, 'circuit.openUntil': new Date(Date.now() - 1) } },
    );
    receiver.respondWith(() => ({ status: 200 }));
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await processDelivery(job!, ctx())).toBe('succeeded');
    expect((await Endpoint.findById(ep._id).lean())?.circuit).toMatchObject({ state: 'closed', failures: 0 });
  });

  it('sets a probe deadline when moving to half_open', async () => {
    const { ep } = await createEndpoint();
    const now = new Date();
    await Endpoint.updateOne(
      { _id: ep._id },
      { $set: { 'circuit.state': 'open', 'circuit.failures': 5, 'circuit.openUntil': new Date(now.getTime() - 1) } },
    );
    expect(await checkCircuit(ep._id, now)).toEqual({ allow: true, probe: true });
    const circuit = (await Endpoint.findById(ep._id).lean())?.circuit;
    expect(circuit?.state).toBe('half_open');
    expect(circuit?.openUntil?.getTime()).toBe(now.getTime() + PROBE_TIMEOUT_MS);
  });

  it('sends the next delivery when a half_open probe never reported back', async () => {
    // The probe's worker died: the circuit is half_open and its probe deadline has passed.
    const { ep } = await createEndpoint();
    await Endpoint.updateOne(
      { _id: ep._id },
      { $set: { 'circuit.state': 'half_open', 'circuit.failures': 5, 'circuit.openUntil': new Date(Date.now() - 1) } },
    );
    receiver.respondWith(() => ({ status: 200 }));
    receiver.received.length = 0;
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await processDelivery(job!, ctx())).toBe('succeeded');
    expect(receiver.received).toHaveLength(1);
    expect((await Endpoint.findById(ep._id).lean())?.circuit).toMatchObject({ state: 'closed', failures: 0 });
  });

  it('still defers while a half_open probe is within its deadline', async () => {
    const { ep } = await createEndpoint();
    await Endpoint.updateOne(
      { _id: ep._id },
      { $set: { 'circuit.state': 'half_open', 'circuit.failures': 5, 'circuit.openUntil': new Date(Date.now() + 60_000) } },
    );
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await processDelivery(job!, ctx())).toBe('deferred_circuit');
    expect((await Endpoint.findById(ep._id).lean())?.circuit?.state).toBe('half_open');
  });

  it('lets exactly one worker take over an expired probe', async () => {
    const { ep } = await createEndpoint();
    const now = new Date();
    await Endpoint.updateOne(
      { _id: ep._id },
      { $set: { 'circuit.state': 'half_open', 'circuit.openUntil': new Date(now.getTime() - 1) } },
    );
    const decisions = await Promise.all(Array.from({ length: 10 }, () => checkCircuit(ep._id, now)));
    expect(decisions.filter((d) => d.allow)).toHaveLength(1);
  });
});

describe('replay', () => {
  it('requeues a dead delivery with a fresh retry budget and keeps its history', async () => {
    await createEndpoint();
    receiver.respondWith(() => ({ status: 500 }));
    const { event } = await ingest();
    const delivery = await Delivery.findOne({ eventId: event._id }).lean();
    await runToCompletion(delivery!._id);

    expect(await replayDeliveries({ projectId: PROJECT, deliveryIds: [delivery!._id] })).toBe(1);
    const requeued = await Delivery.findById(delivery!._id).lean();
    expect(requeued).toMatchObject({ status: 'pending', attemptCount: 0, totalAttempts: 3, replays: 1 });

    receiver.respondWith(() => ({ status: 200 }));
    const final = await runToCompletion(delivery!._id);
    expect(final?.status).toBe('succeeded');
    const attempts = await Attempt.find({ deliveryId: delivery!._id }).sort({ n: 1 }).lean();
    expect(attempts.map((a) => a.n)).toEqual([1, 2, 3, 4]);
  });

  it('never touches deliveries that are still in flight', async () => {
    await createEndpoint();
    await ingest();
    const job = await claimNext('worker-a', 30_000);
    expect(await replayDeliveries({ projectId: PROJECT, deliveryIds: [job!._id] })).toBe(0);
  });
});
