/**
 * Load test: proves no delivery is lost or duplicated under concurrency.
 *
 *   npm run loadtest                              # 5,000 events, 2 workers, 120 s timeout
 *   npm run loadtest -- --events 20000 --timeout 300000
 *
 * Uses MONGO_URL (default mongodb://localhost:27017) with a throwaway database that is dropped
 * afterwards. Starts a local receiver that counts hits per webhook-id, runs 2 workers in this process,
 * ingests the events while they run, waits for the queue to drain, then checks that every event
 * arrived exactly once. Exits 1 if anything is missing, duplicated, undelivered or too slow.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Attempt,
  DEFAULT_CIRCUIT,
  Delivery,
  Endpoint,
  Event,
  connectDb,
  disconnectDb,
  generateSecret,
  ingestEvent,
  mongoose,
} from '@hookrelay/core';
import pino from 'pino';
import { startWorker } from '../apps/worker/src/worker.js';

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  const n = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const EVENTS = arg('events', 5_000);
const TIMEOUT_MS = arg('timeout', 120_000);
const WORKERS = 2;
const SLOTS_PER_WORKER = 10;
const INGEST_BATCH = 100;
const PROJECT = 'usr_loadtest';

const percentile = (sorted: number[], p: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]! : NaN;
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });

async function main(): Promise<boolean> {
  // ---- receiver: answers 200 at once, records hits per webhook-id and the first-hit time
  const hits = new Map<string, { count: number; firstAt: number }>();
  const server = createServer((req, res) => {
    req.resume(); // the body isn't needed
    req.on('end', () => {
      const id = String(req.headers['webhook-id']);
      const hit = hits.get(id);
      if (hit) hit.count++;
      else hits.set(id, { count: 1, firstAt: Date.now() });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;

  // ---- database: a throwaway one, with real indexes so the queries use real plans
  const base = new URL(process.env.MONGO_URL ?? 'mongodb://localhost:27017');
  base.pathname = `/hookrelay_loadtest_${randomBytes(4).toString('hex')}`;
  await connectDb(base.toString());
  console.log(`Database ${base.pathname.slice(1)}, receiver ${url}`);

  const workers: ReturnType<typeof startWorker>[] = [];
  try {
    await Promise.all([Event.syncIndexes(), Delivery.syncIndexes(), Endpoint.syncIndexes(), Attempt.syncIndexes()]);
    await Endpoint.create({
      projectId: PROJECT,
      url,
      eventTypes: ['*'],
      secrets: [{ value: generateSecret(), createdAt: new Date(), expiresAt: null }],
    });

    // ---- workers first, so latency measures delivery, not time spent queued before any worker ran
    const logger = pino({ level: 'silent' });
    for (let w = 0; w < WORKERS; w++) {
      workers.push(
        startWorker({
          workerId: `load-${String.fromCharCode(97 + w)}`,
          concurrency: SLOTS_PER_WORKER,
          leaseMs: 30_000,
          idlePollMs: 50,
          requestTimeoutMs: 10_000,
          retryPolicy: { baseMs: 100, capMs: 1_000, maxAttempts: 5, minMs: 10 },
          circuit: DEFAULT_CIRCUIT,
          urlGuard: { allowedPrivateHosts: ['127.0.0.1'] },
          logger,
        }),
      );
    }

    // ---- ingest
    const started = Date.now();
    for (let i = 0; i < EVENTS; i += INGEST_BATCH) {
      await Promise.all(
        Array.from({ length: Math.min(INGEST_BATCH, EVENTS - i) }, (_, j) =>
          ingestEvent({ projectId: PROJECT, idempotencyKey: `load-${i + j}`, type: 'load.test', payload: { n: i + j } }),
        ),
      );
    }
    console.log(`Ingested ${fmt(EVENTS)} events in ${fmt(Date.now() - started)} ms`);

    // ---- wait for the queue to drain
    const deadline = started + TIMEOUT_MS;
    let timedOut = false;
    while ((await Delivery.countDocuments({ status: 'succeeded' })) < EVENTS) {
      if (Date.now() > deadline) {
        timedOut = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    await Promise.all(workers.splice(0).map((w) => w.stop()));

    // ---- check: every event arrived exactly once
    const events = await Event.find({}, { _id: 1, createdAt: 1 }).lean<{ _id: string; createdAt: Date }[]>();
    const missing = events.filter((e) => !hits.has(e._id));
    const duplicates = [...hits].filter(([, h]) => h.count > 1);
    const eventIds = new Set(events.map((e) => e._id));
    const unknown = [...hits.keys()].filter((id) => !eventIds.has(id));
    const statuses = await Delivery.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
    const notSucceeded = statuses.filter((s) => s._id !== 'succeeded').reduce((sum, s) => sum + s.n, 0);
    const attempts = await Attempt.countDocuments();
    const byWorker = await Attempt.aggregate<{ _id: string; n: number }>([
      { $group: { _id: '$workerId', n: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);

    // ---- report
    const lastHit = Math.max(...[...hits.values()].map((h) => h.firstAt));
    const totalMs = lastHit - started;
    const latencies = events
      .filter((e) => hits.has(e._id))
      .map((e) => hits.get(e._id)!.firstAt - new Date(e.createdAt).getTime())
      .sort((a, b) => a - b);

    console.log('');
    console.log(`Events          ${fmt(events.length)}`);
    console.log(`Missing         ${missing.length}`);
    console.log(`Duplicates      ${duplicates.length}`);
    console.log(`Unknown ids     ${unknown.length}`);
    console.log(`Not succeeded   ${notSucceeded}${notSucceeded ? `  (${statuses.map((s) => `${s._id}: ${s.n}`).join(', ')})` : ''}`);
    console.log(`Attempts        ${fmt(attempts)}`);
    console.log(`By worker       ${byWorker.map((w) => `${w._id}: ${fmt(w.n)}`).join(', ')}`);
    console.log(`Total time      ${fmt(totalMs)} ms  (first ingest to last delivery)`);
    console.log(`Throughput      ${fmt(hits.size / (totalMs / 1000))} deliveries/s`);
    console.log(`Latency p50     ${fmt(percentile(latencies, 50))} ms  (event createdAt to receiver hit)`);
    console.log(`Latency p95     ${fmt(percentile(latencies, 95))} ms`);
    console.log('');

    const failures = [
      timedOut && `queue did not drain within ${fmt(TIMEOUT_MS)} ms`,
      events.length !== EVENTS && `expected ${EVENTS} events, found ${events.length}`,
      missing.length > 0 && `${missing.length} missing (e.g. ${missing.slice(0, 3).map((e) => e._id).join(', ')})`,
      duplicates.length > 0 && `${duplicates.length} duplicated (e.g. ${duplicates.slice(0, 3).map(([id, h]) => `${id} x${h.count}`).join(', ')})`,
      unknown.length > 0 && `${unknown.length} hits for unknown webhook-ids`,
      notSucceeded > 0 && `${notSucceeded} deliveries not succeeded`,
      attempts !== EVENTS && `expected ${EVENTS} attempts, found ${attempts}`,
    ].filter(Boolean);

    if (failures.length) {
      console.error(`FAIL: ${failures.join('; ')}`);
      return false;
    }
    console.log(`PASS: ${fmt(EVENTS)} events delivered exactly once (missing 0, duplicates 0)`);
    return true;
  } finally {
    await Promise.all(workers.map((w) => w.stop()));
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await disconnectDb();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
