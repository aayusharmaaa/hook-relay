import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3001),
  MONGO_URL: z.string().default('mongodb://localhost:27017/hookrelay'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').default('dev-only-secret-change-me'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  CORS_ORIGINS: csv.default('http://localhost:5173'),
  /** Hostnames allowed to resolve to private IPs, e.g. "receiver,localhost" for local demos. */
  ALLOWED_PRIVATE_HOSTS: csv,
  ALLOW_HTTP_ENDPOINTS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  INGEST_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(1200),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const c = parsed.data;
  if (c.NODE_ENV === 'production' && c.JWT_SECRET === 'dev-only-secret-change-me') {
    throw new Error('Set JWT_SECRET in production');
  }
  return {
    env: c.NODE_ENV,
    port: c.PORT,
    mongoUrl: c.MONGO_URL,
    jwtSecret: c.JWT_SECRET,
    jwtExpiresIn: c.JWT_EXPIRES_IN,
    corsOrigins: c.CORS_ORIGINS,
    ingestRateLimitPerMin: c.INGEST_RATE_LIMIT_PER_MIN,
    urlGuard: { allowedPrivateHosts: c.ALLOWED_PRIVATE_HOSTS, allowHttp: c.ALLOW_HTTP_ENDPOINTS },
  };
}
