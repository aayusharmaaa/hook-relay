import { Router } from 'express';
import { listEventTypesQuerySchema } from '@hookrelay/core';
import { auth } from '../middleware/auth.js';
import { listEventTypes } from '../services/eventTypes.js';
import { parse } from '../validate.js';

export function eventTypeRoutes() {
  const router = Router();

  /** The project's event types, busiest in the last 24 hours first. Optional ?q= prefix filter. */
  router.get('/', async (req, res) => {
    const { q } = parse(listEventTypesQuerySchema, req.query);
    res.json({ data: await listEventTypes(auth(req).projectId, q) });
  });

  return router;
}
