import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Attempt, Delivery, Endpoint, generateSecret, ingestEvent } from '@hookrelay/core';
import pino from 'pino';
import { useTestDb } from '../../../../packages/core/test/helpers/db.js';
import { startTestReceiver } from '../../../../packages/core/test/helpers/receiver.js';
import { startWorker, type WorkerOptions } from '../../src/worker.js';

useTestDb();

let receiver: Awaited<ReturnType<typeof startTestReceiver>>;
beforeAll(async () => {
  receiver = await startTestReceiver();
});
afterAll(async () => {
  await receiver.close();
});

const PROJECT = 'usr_worker_test';
const silent = pino({ level: 'silent' });

function options(overrides: Partial<WorkerOptions> = {}): WorkerOptions {
  return {
    workerId: 'worker-a',
    concurrency: 2,
    leaseMs: 30_000,
    idlePollMs: 50,
    requestTimeoutMs: 5_000,
    retryPolicy: { baseMs: 10, capMs: 50, maxAttempts: 3, minMs: 1 },
    circuit: { failureThreshold: 100, cooldownMs: 60_000 },
    urlGuard: { allowedPrivateHosts: ['127.0.0.1'] },
    logger: silent,
    ...overrides,
  };
}

/** Polls until `check` returns true, or fails after `timeoutMs`. */
async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 10_000, what = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

/** One endpoint pointing at the test receiver, and a fresh receiver log. */
async function setup() {
  receiver.received.length = 0;
  receiver.respondWith(() => ({ status: 200 }));
  await Endpoint.create({
    projectId: PROJECT,
    url: receiver.url,
    eventTypes: ['*'],
    secrets: [{ value: generateSecret(), createdAt: new Date(), expiresAt: null }],
  });
}

const ingest = (key: string) =>
  ingestEvent({ projectId: PROJECT, idempotencyKey: key, type: 'payment.succeeded', payload: { key } });

/** webhook-id -> number of times the receiver saw it. */
function hitsById() {
  const hits = new Map<string, number>();
  for (const r of receiver.received) {
    const id = String(r.headers['webhook-id']);
    hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  return hits;
}

describe('worker', () => {
  it('picks up a pending delivery and delivers it', async () => {
    await setup();
    const { event } = await ingest('pickup');
    const worker = startWorker(options());
    try {
      await waitFor(async () => (await Delivery.findOne({ eventId: event._id }).lean())?.status === 'succeeded', 10_000, 'delivery');
      expect(receiver.received).toHaveLength(1);
      expect(receiver.received[0]!.headers['webhook-id']).toBe(event._id);
      const attempts = await Attempt.find({ eventId: event._id }).lean();
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ workerId: 'worker-a', outcome: 'success' });
    } finally {
      await worker.stop();
    }
  });

  it('stop() waits for an in-flight delivery to finish', async () => {
    await setup();
    receiver.respondWith(() => ({ status: 200, delayMs: 800 }));
    const { event } = await ingest('in-flight');
    const worker = startWorker(options());
    let stopped = false;
    try {
      // The request has reached the receiver, which is holding its reply: the delivery is mid-flight.
      await waitFor(() => receiver.received.length === 1, 10_000, 'the request to arrive');
      expect((await Delivery.findOne({ eventId: event._id }).lean())?.status).toBe('in_flight');

      const started = Date.now();
      await worker.stop();
      stopped = true;
      const elapsed = Date.now() - started;

      const delivery = await Delivery.findOne({ eventId: event._id }).lean();
      expect(delivery?.status, 'delivery status when stop() resolved').toBe('succeeded');
      expect(await Attempt.countDocuments({ eventId: event._id })).toBe(1);
      // It really waited for the held reply rather than returning straight away.
      expect(elapsed).toBeGreaterThan(300);
    } finally {
      if (!stopped) await worker.stop();
    }
  });

  it('stop() resolves quickly while every slot is asleep', async () => {
    await setup();
    // A 10 s idle sleep: stop() can only be fast if it wakes the sleeping slots.
    const worker = startWorker(options({ concurrency: 5, idlePollMs: 10_000 }));
    await new Promise((r) => setTimeout(r, 100)); // every slot has found the queue empty and is asleep

    const started = Date.now();
    await worker.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('two workers on the same queue never deliver the same delivery twice', async () => {
    await setup();
    const count = 200;
    for (let i = 0; i < count; i += 50) {
      await Promise.all(Array.from({ length: Math.min(50, count - i) }, (_, j) => ingest(`pair-${i + j}`)));
    }
    const a = startWorker(options({ workerId: 'worker-a', concurrency: 5 }));
    const b = startWorker(options({ workerId: 'worker-b', concurrency: 5 }));
    try {
      await waitFor(async () => (await Delivery.countDocuments({ status: 'succeeded' })) === count, 25_000, 'all deliveries');
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }

    const hits = hitsById();
    expect(hits.size).toBe(count);
    expect([...hits.values()].filter((n) => n > 1), 'webhook-ids delivered more than once').toEqual([]);

    const perDelivery = await Attempt.aggregate<{ _id: string; n: number }>([
      { $group: { _id: '$deliveryId', n: { $sum: 1 } } },
      { $match: { n: { $ne: 1 } } },
    ]);
    expect(perDelivery, 'deliveries with other than one attempt').toEqual([]);
    expect(await Attempt.countDocuments()).toBe(count);

    // Both workers really took part.
    const byWorker = await Attempt.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$workerId', n: { $sum: 1 } } }]);
    expect(byWorker.map((w) => w._id).sort()).toEqual(['worker-a', 'worker-b']);
  });

  it('reclaims a delivery left in_flight by a crashed worker once its lease expires', async () => {
    await setup();
    const { event } = await ingest('crashed');
    await Delivery.updateOne(
      { eventId: event._id },
      { $set: { status: 'in_flight', leaseOwner: 'crashed-worker', leaseUntil: new Date(Date.now() - 1_000) } },
    );

    const worker = startWorker(options({ workerId: 'rescuer' }));
    try {
      await waitFor(async () => (await Delivery.findOne({ eventId: event._id }).lean())?.status === 'succeeded', 10_000, 'delivery');
    } finally {
      await worker.stop();
    }
    expect(receiver.received).toHaveLength(1);
    const attempts = await Attempt.find({ eventId: event._id }).lean();
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.workerId).toBe('rescuer');
    expect((await Delivery.findOne({ eventId: event._id }).lean())?.leaseOwner).toBeNull();
  });
});
