import cors from 'cors';
import express from 'express';
import { verify } from '@hookrelay/core';

/**
 * Chaos Receiver: a webhook receiver for demos and tests whose behaviour you switch at runtime.
 * It also does what a real receiver should: verifies signatures and ignores duplicate webhook-ids.
 */
export const modes = ['healthy', 'error500', 'timeout', 'slow', 'flaky', 'ratelimit', 'gone'] as const;
export type Mode = (typeof modes)[number];

export interface LogEntry {
  at: string;
  hook: string;
  webhookId: string | null;
  eventType: string | null;
  mode: Mode;
  responseStatus: number;
  signature: 'valid' | 'invalid' | 'no_secret';
  signatureReason?: string;
  duplicate: boolean;
}

const MAX_LOG = 200;
const MAX_REMEMBERED_IDS = 10_000;

export function createReceiver(options: { corsOrigins: string[]; timeoutHangMs?: number; slowMs?: number }) {
  const state = {
    mode: 'healthy' as Mode,
    secrets: new Map<string, string>(),
    processed: new Set<string>(),
    log: [] as LogEntry[],
  };

  const app = express();
  app.use(cors({ origin: options.corsOrigins }));

  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/control', (_req, res) => {
    res.json({ data: { mode: state.mode, modes, hooks: [...state.secrets.keys()] } });
  });

  app.put('/control', express.json(), (req, res) => {
    const mode = req.body?.mode;
    if (!modes.includes(mode)) {
      res.status(400).json({ error: { code: 'INVALID_MODE', message: `mode must be one of: ${modes.join(', ')}` } });
      return;
    }
    state.mode = mode;
    res.json({ data: { mode } });
  });

  /** Register the signing secret for /hooks/:name, so the receiver can verify what it gets. */
  app.put('/secrets/:name', express.json(), (req, res) => {
    const secret = req.body?.secret;
    if (typeof secret !== 'string' || !secret.startsWith('whsec_')) {
      res.status(400).json({ error: { code: 'INVALID_SECRET', message: 'secret must be a whsec_ value' } });
      return;
    }
    state.secrets.set(req.params.name, secret);
    res.status(204).end();
  });

  app.get('/log', (_req, res) => {
    res.json({ data: state.log });
  });

  app.delete('/log', (_req, res) => {
    state.log = [];
    state.processed.clear();
    res.status(204).end();
  });

  // Raw text body: the signature covers the exact bytes sent, so we must not re-serialise JSON first.
  app.post('/hooks/:name', express.text({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const body = typeof req.body === 'string' ? req.body : '';
    const webhookId = req.header('webhook-id') ?? null;
    const secret = state.secrets.get(req.params.name);

    let signature: LogEntry['signature'] = 'no_secret';
    let signatureReason: string | undefined;
    if (secret) {
      const result = verify(
        secret,
        { id: webhookId ?? undefined, timestamp: req.header('webhook-timestamp'), signature: req.header('webhook-signature') },
        body,
      );
      signature = result.ok ? 'valid' : 'invalid';
      if (!result.ok) signatureReason = result.reason;
    }

    let eventType: string | null = null;
    try {
      eventType = (JSON.parse(body) as { type?: string }).type ?? null;
    } catch {
      /* not JSON: logged with a null type */
    }

    const mode = state.mode;
    const duplicate = webhookId !== null && state.processed.has(webhookId);
    const status = await respond(mode, signature, options);

    if (status >= 200 && status < 300 && webhookId && !duplicate) {
      // A real receiver would do its work here, exactly once per webhook-id.
      state.processed.add(webhookId);
      if (state.processed.size > MAX_REMEMBERED_IDS) {
        state.processed.delete(state.processed.values().next().value as string);
      }
    }

    state.log.unshift({
      at: new Date().toISOString(),
      hook: req.params.name,
      webhookId,
      eventType,
      mode,
      responseStatus: status,
      signature,
      signatureReason,
      duplicate,
    });
    state.log.length = Math.min(state.log.length, MAX_LOG);

    if (status === 429) res.setHeader('Retry-After', '5');
    if (res.headersSent || res.destroyed) return;
    res.status(status).json(
      status < 300 ? { received: true, duplicate } : { error: `Chaos Receiver is in "${mode}" mode` },
    );
  });

  return { app, state };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function respond(
  mode: Mode,
  signature: LogEntry['signature'],
  options: { timeoutHangMs?: number; slowMs?: number },
): Promise<number> {
  if (signature === 'invalid') return 401;
  switch (mode) {
    case 'healthy':
      return 200;
    case 'error500':
      return 500;
    case 'timeout':
      await delay(options.timeoutHangMs ?? 15_000); // longer than the worker's 10 s timeout
      return 200;
    case 'slow':
      await delay(options.slowMs ?? 3_000);
      return 200;
    case 'flaky':
      return Math.random() < 0.5 ? 500 : 200;
    case 'ratelimit':
      return 429;
    case 'gone':
      return 410;
  }
}
