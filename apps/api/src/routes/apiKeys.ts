import { Router } from 'express';
import { ApiKey, apiKeyCreateSchema } from '@hookrelay/core';
import { notFound } from '../errors.js';
import { auth, requireSession } from '../middleware/auth.js';
import { withId } from '../serialize.js';
import { createApiKey } from '../services/auth.js';
import { parse } from '../validate.js';

export function apiKeyRoutes() {
  const router = Router();
  router.use(requireSession);

  router.get('/', async (req, res) => {
    const keys = await ApiKey.find({ projectId: auth(req).projectId })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ data: keys.map(withId) });
  });

  router.post('/', async (req, res) => {
    const { name } = parse(apiKeyCreateSchema, req.body);
    const { key, doc } = await createApiKey(auth(req).projectId, name);
    const { keyHash: _hidden, ...safe } = doc.toObject();
    // `key` is shown once. Only its hash is stored.
    res.status(201).json({ data: { ...withId(safe), key } });
  });

  router.delete('/:id', async (req, res) => {
    const result = await ApiKey.updateOne(
      { _id: req.params.id, projectId: auth(req).projectId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
    if (result.matchedCount === 0) throw notFound('API key');
    res.status(204).end();
  });

  return router;
}
