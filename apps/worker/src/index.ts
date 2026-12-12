import { hostname } from 'node:os';
import { DEFAULT_CIRCUIT, DEFAULT_RETRY_POLICY, connectDb, disconnectDb } from '@hookrelay/core';
import pino from 'pino';
import { z } from 'zod';
import { startWorker } from './worker.js';

const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  );

const env = z
  .object({
    MONGO_URL: z.string().default('mongodb://localhost:27017/hookrelay'),
    WORKER_ID: z.string().default(`${hostname()}-${process.pid}`),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
    LEASE_MS: z.coerce.number().int().positive().default(30_000),
    IDLE_POLL_MS: z.coerce.number().int().positive().default(500),
    REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    RETRY_BASE_MS: z.coerce.number().int().positive().default(DEFAULT_RETRY_POLICY.baseMs),
    RETRY_CAP_MS: z.coerce.number().int().positive().default(DEFAULT_RETRY_POLICY.capMs),
    RETRY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(DEFAULT_RETRY_POLICY.maxAttempts),
    CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(DEFAULT_CIRCUIT.failureThreshold),
    CIRCUIT_COOLDOWN_MS: z.coerce.number().int().positive().default(DEFAULT_CIRCUIT.cooldownMs),
    ALLOWED_PRIVATE_HOSTS: csv,
    ALLOW_HTTP_ENDPOINTS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .parse(process.env);

const logger = pino({ level: 'info', base: { workerId: env.WORKER_ID } });

await connectDb(env.MONGO_URL);
const worker = startWorker({
  workerId: env.WORKER_ID,
  concurrency: env.WORKER_CONCURRENCY,
  leaseMs: env.LEASE_MS,
  idlePollMs: env.IDLE_POLL_MS,
  requestTimeoutMs: env.REQUEST_TIMEOUT_MS,
  retryPolicy: {
    ...DEFAULT_RETRY_POLICY,
    baseMs: env.RETRY_BASE_MS,
    capMs: env.RETRY_CAP_MS,
    maxAttempts: env.RETRY_MAX_ATTEMPTS,
  },
  circuit: { failureThreshold: env.CIRCUIT_FAILURE_THRESHOLD, cooldownMs: env.CIRCUIT_COOLDOWN_MS },
  urlGuard: { allowedPrivateHosts: env.ALLOWED_PRIVATE_HOSTS, allowHttp: env.ALLOW_HTTP_ENDPOINTS },
  logger,
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'finishing in-flight deliveries, then exiting');
  await worker.stop();
  await disconnectDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
