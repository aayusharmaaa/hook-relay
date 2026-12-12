import { Router } from 'express';
import { Delivery, Endpoint, bulkReplaySchema, listDeliveriesQuerySchema, replayDeliveries } from '@hookrelay/core';
import { AppError, notFound } from '../errors.js';
import { auth } from '../middleware/auth.js';
import { page, withId } from '../serialize.js';
import { parse } from '../validate.js';

export function deliveryRoutes() {
  const router = Router();

  router.get('/', async (req, res) => {
    const { projectId } = auth(req);
    const q = parse(listDeliveriesQuerySchema, req.query);
    const filter: Record<string, unknown> = { projectId };
    if (q.status) filter.status = q.status;
    if (q.endpointId) filter.endpointId = q.endpointId;
    if (q.cursor) filter._id = { $lt: q.cursor };

    // One extra row tells page() whether there is a next page.
    const rows = await Delivery.find(filter).sort({ _id: -1 }).limit(q.limit + 1).lean();
    const deliveries = rows.slice(0, q.limit);
    const endpoints = await Endpoint.find({ _id: { $in: [...new Set(deliveries.map((d) => d.endpointId))] } }, { url: 1 }).lean();
    const urlById = new Map(endpoints.map((ep) => [ep._id, ep.url]));

    res.json(
      page(
        // rows, not deliveries: the extra row is dropped by page() and only sets nextCursor.
        rows.map((d) => ({ ...withId(d), endpointUrl: urlById.get(d.endpointId) ?? null })),
        q.limit,
      ),
    );
  });

  router.post('/:id/replay', async (req, res) => {
    const { projectId } = auth(req);
    const delivery = await Delivery.findOne({ _id: req.params.id, projectId }, { status: 1 }).lean();
    if (!delivery) throw notFound('Delivery');
    if (!['dead', 'succeeded'].includes(delivery.status)) {
      throw new AppError(
        409,
        'DELIVERY_NOT_FINISHED',
        `Delivery is ${delivery.status}; only finished deliveries can be replayed`,
      );
    }
    const replayed = await replayDeliveries({ projectId, deliveryIds: [delivery._id] });
    res.status(202).json({ data: { replayed } });
  });

  return router;
}

/** Bulk replay from the dead-letter queue: specific deliveries, or everything dead (optionally for one endpoint). */
export function dlqRoutes() {
  const router = Router();
  router.post('/replay', async (req, res) => {
    const { projectId } = auth(req);
    const input = parse(bulkReplaySchema, req.body);
    const replayed =
      'deliveryIds' in input
        ? await replayDeliveries({ projectId, deliveryIds: input.deliveryIds, statuses: ['dead'] })
        : await replayDeliveries({ projectId, endpointId: input.endpointId, statuses: ['dead'] });
    res.status(202).json({ data: { replayed } });
  });
  return router;
}
