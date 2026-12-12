import { Router } from 'express';
import {
  Attempt,
  Delivery,
  Endpoint,
  Event,
  eventCreateSchema,
  idempotencyKeySchema,
  ingestEvent,
  listEventsQuerySchema,
} from '@hookrelay/core';
import { notFound } from '../errors.js';
import { auth } from '../middleware/auth.js';
import { page, withId } from '../serialize.js';
import { parse } from '../validate.js';

export function eventRoutes() {
  const router = Router();

  /**
   * Ingest. Requires an Idempotency-Key header: sending the same key again returns the
   * original event (200 + Idempotent-Replayed: true) instead of creating a duplicate.
   */
  router.post('/', async (req, res) => {
    const idempotencyKey = parse(idempotencyKeySchema, req.header('idempotency-key') ?? '');
    const { type, payload } = parse(eventCreateSchema, req.body);
    const { event, created, deliveries } = await ingestEvent({
      projectId: auth(req).projectId,
      idempotencyKey,
      type,
      payload,
    });
    if (!created) res.setHeader('Idempotent-Replayed', 'true');
    res.status(created ? 202 : 200).json({
      data: { id: event._id, type: event.type, createdAt: event.createdAt, deliveries },
    });
  });

  router.get('/', async (req, res) => {
    const { projectId } = auth(req);
    const q = parse(listEventsQuerySchema, req.query);

    const filter: Record<string, unknown> = { projectId };
    if (q.type) filter.type = q.type;
    if (q.cursor) filter._id = { $lt: q.cursor };
    if (q.status || q.endpointId) {
      // Delivery-level filters: find matching events through their deliveries.
      const dFilter: Record<string, unknown> = { projectId };
      if (q.status) dFilter.status = q.status;
      if (q.endpointId) dFilter.endpointId = q.endpointId;
      if (q.cursor) dFilter.eventId = { $lt: q.cursor };
      const ids = await Delivery.find(dFilter, { eventId: 1 })
        .sort({ eventId: -1 })
        .limit(q.limit * 5)
        .lean();
      filter._id = { $in: [...new Set(ids.map((d) => d.eventId))] };
    }

    const events = await Event.find(filter, { requestHash: 0 }).sort({ _id: -1 }).limit(q.limit).lean();
    const summaries = await Delivery.aggregate<{ _id: string; statuses: string[] }>([
      { $match: { eventId: { $in: events.map((e) => e._id) } } },
      { $group: { _id: '$eventId', statuses: { $push: '$status' } } },
    ]);
    const byEvent = new Map(summaries.map((s) => [s._id, s.statuses]));

    res.json(
      page(
        events.map((e) => ({ ...withId(e), deliveryStatuses: byEvent.get(e._id) ?? [] })),
        q.limit,
      ),
    );
  });

  /** One event with every delivery and every attempt: the data behind the delivery timeline. */
  router.get('/:id', async (req, res) => {
    const { projectId } = auth(req);
    const event = await Event.findOne({ _id: req.params.id, projectId }, { requestHash: 0 }).lean();
    if (!event) throw notFound('Event');

    const deliveries = await Delivery.find({ eventId: event._id }).sort({ createdAt: 1 }).lean();
    const [attempts, endpoints] = await Promise.all([
      Attempt.find({ eventId: event._id }).sort({ n: 1 }).lean(),
      Endpoint.find({ _id: { $in: deliveries.map((d) => d.endpointId) } }, { url: 1, description: 1 }).lean(),
    ]);
    const endpointById = new Map(endpoints.map((ep) => [ep._id, ep]));

    res.json({
      data: {
        ...withId(event),
        deliveries: deliveries.map((d) => ({
          ...withId(d),
          endpoint: endpointById.has(d.endpointId)
            ? withId(endpointById.get(d.endpointId)!)
            : { id: d.endpointId, url: '(deleted endpoint)', description: '' },
          attempts: attempts.filter((a) => a.deliveryId === d._id).map(withId),
        })),
      },
    });
  });

  return router;
}
