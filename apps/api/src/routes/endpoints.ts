import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import {
  Delivery,
  Endpoint,
  activeSecrets,
  assertSafeUrl,
  endpointCreateSchema,
  endpointUpdateSchema,
  generateSecret,
  ingestEvent,
} from '@hookrelay/core';
import type { Config } from '../config.js';
import { notFound } from '../errors.js';
import { auth } from '../middleware/auth.js';
import { withId } from '../serialize.js';
import { endpointHealth } from '../services/stats.js';
import { parse } from '../validate.js';

/** During rotation the old secret keeps signing for this long, so receivers can switch over safely. */
const ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;

export function endpointRoutes(config: Config) {
  const router = Router();

  router.get('/', async (req, res) => {
    const { projectId } = auth(req);
    const [endpoints, health] = await Promise.all([
      Endpoint.find({ projectId }).sort({ createdAt: -1 }).lean(),
      endpointHealth(projectId),
    ]);
    res.json({
      data: endpoints.map((ep) => ({
        ...withId(ep),
        health: health.get(ep._id) ?? { attempts24h: 0, successRate24h: null, dead: 0, backlog: 0 },
      })),
    });
  });

  router.post('/', async (req, res) => {
    const input = parse(endpointCreateSchema, req.body);
    await assertSafeUrl(input.url, config.urlGuard);
    const secret = generateSecret();
    const ep = await Endpoint.create({
      ...input,
      projectId: auth(req).projectId,
      secrets: [{ value: secret, createdAt: new Date(), expiresAt: null }],
    });
    const { secrets: _secrets, ...safe } = ep.toObject();
    res.status(201).json({ data: { ...withId(safe), secret } });
  });

  router.get('/:id', async (req, res) => {
    const { projectId } = auth(req);
    const ep = await Endpoint.findOne({ _id: req.params.id, projectId }).lean();
    if (!ep) throw notFound('Endpoint');
    const health = (await endpointHealth(projectId)).get(ep._id);
    res.json({ data: { ...withId(ep), health: health ?? { attempts24h: 0, successRate24h: null, dead: 0, backlog: 0 } } });
  });

  router.get('/:id/secret', async (req, res) => {
    const ep = await Endpoint.findOne({ _id: req.params.id, projectId: auth(req).projectId })
      .select('+secrets')
      .lean();
    if (!ep) throw notFound('Endpoint');
    const current = ep.secrets.find((s) => !s.expiresAt) ?? ep.secrets.at(-1);
    res.json({ data: { secret: current?.value, activeSecrets: activeSecrets(ep.secrets).length } });
  });

  router.patch('/:id', async (req, res) => {
    const input = parse(endpointUpdateSchema, req.body);
    if (input.url) await assertSafeUrl(input.url, config.urlGuard);

    const update: Record<string, unknown> = { ...input };
    if (input.status === 'active') {
      // Re-activating also clears a 410 disable and resets the circuit: the user says it's fixed.
      Object.assign(update, {
        disabledReason: null,
        'circuit.state': 'closed',
        'circuit.failures': 0,
        'circuit.openUntil': null,
      });
    }
    const ep = await Endpoint.findOneAndUpdate(
      { _id: req.params.id, projectId: auth(req).projectId },
      { $set: update },
      { new: true, runValidators: true },
    ).lean();
    if (!ep) throw notFound('Endpoint');
    res.json({ data: withId(ep) });
  });

  router.delete('/:id', async (req, res) => {
    const { projectId } = auth(req);
    const result = await Endpoint.deleteOne({ _id: req.params.id, projectId });
    if (result.deletedCount === 0) throw notFound('Endpoint');
    // Queued work for this endpoint can never be delivered now. Close it out so it doesn't sit in the queue.
    await Delivery.updateMany(
      { endpointId: req.params.id, status: { $in: ['pending', 'retrying'] } },
      { $set: { status: 'dead', lastError: 'Endpoint was deleted', completedAt: new Date() } },
    );
    res.status(204).end();
  });

  router.post('/:id/rotate-secret', async (req, res) => {
    const now = new Date();
    const ep = await Endpoint.findOne({ _id: req.params.id, projectId: auth(req).projectId }).select('+secrets');
    if (!ep) throw notFound('Endpoint');
    const secret = generateSecret();
    const kept = ep.secrets
      .filter((s) => !s.expiresAt || s.expiresAt > now)
      .map((s) => ({
        value: s.value,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt ?? new Date(now.getTime() + ROTATION_OVERLAP_MS),
      }));
    ep.set('secrets', [...kept, { value: secret, createdAt: now, expiresAt: null }]);
    await ep.save();
    res.json({ data: { secret, previousSecretExpiresAt: new Date(now.getTime() + ROTATION_OVERLAP_MS) } });
  });

  router.post('/:id/test', async (req, res) => {
    const { projectId } = auth(req);
    const ep = await Endpoint.findOne({ _id: req.params.id, projectId }).lean();
    if (!ep) throw notFound('Endpoint');
    const result = await ingestEvent({
      projectId,
      idempotencyKey: `test_${randomUUID()}`,
      type: 'hookrelay.test',
      payload: { message: 'Test event from HookRelay', endpointId: ep._id, sentAt: new Date().toISOString() },
      onlyEndpointId: ep._id,
    });
    res.status(202).json({ data: { eventId: result.event._id } });
  });

  return router;
}
