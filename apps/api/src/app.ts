import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { mongoose } from '@hookrelay/core';
import pino from 'pino';
import { pinoHttp } from 'pino-http';
import type { Config } from './config.js';
import { auth, authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { apiKeyRoutes } from './routes/apiKeys.js';
import { authRoutes } from './routes/auth.js';
import { deliveryRoutes, dlqRoutes } from './routes/deliveries.js';
import { endpointRoutes } from './routes/endpoints.js';
import { eventRoutes } from './routes/events.js';
import { eventTypeRoutes } from './routes/eventTypes.js';
import { overview } from './services/stats.js';

export function createApp(config: Config, logger = pino({ level: config.env === 'test' ? 'silent' : 'info' })) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins, exposedHeaders: ['Idempotent-Replayed'] }));
  app.use(express.json({ limit: '256kb' }));
  if (config.env !== 'test') app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/healthz' } }));

  app.get('/healthz', (_req, res) => {
    const dbUp = mongoose.connection.readyState === 1;
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'degraded', db: dbUp ? 'up' : 'down' });
  });

  const authLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
  // Per caller (API key or user), not per IP, so one noisy producer can't starve the others.
  const ingestLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.ingestRateLimitPerMin,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.auth?.apiKeyId ?? req.auth?.projectId ?? req.ip ?? 'anon',
    handler: (_req, res) => {
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many events, slow down and retry' } });
    },
  });

  const v1 = express.Router();
  v1.use('/auth', config.env === 'test' ? [] : authLimiter, authRoutes(config));

  const protectedRoutes = express.Router();
  protectedRoutes.use(authenticate(config.jwtSecret));
  protectedRoutes.use('/api-keys', apiKeyRoutes());
  protectedRoutes.use('/endpoints', endpointRoutes(config));
  protectedRoutes.post('/events', ingestLimiter);
  protectedRoutes.use('/events', eventRoutes());
  protectedRoutes.use('/event-types', eventTypeRoutes());
  protectedRoutes.use('/deliveries', deliveryRoutes());
  protectedRoutes.use('/dlq', dlqRoutes());
  protectedRoutes.get('/stats/overview', async (req, res) => {
    res.json({ data: await overview(auth(req).projectId) });
  });
  v1.use(protectedRoutes);

  app.use('/v1', v1);
  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
