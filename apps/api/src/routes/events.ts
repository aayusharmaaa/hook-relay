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

    const withStatuses = async <E extends { _id: string }>(events: E[]) => {
      const summaries = await Delivery.aggregate<{ _id: string; statuses: string[] }>([
        { $match: { eventId: { $in: events.map((e) => e._id) } } },
        { $group: { _id: '$eventId', statuses: { $push: '$status' } } },
      ]);
      const byEvent = new Map(summaries.map((s) => [s._id, s.statuses]));
      return events.map((e) => ({ ...withId(e), deliveryStatuses: byEvent.get(e._id) ?? [] }));
    };

    if (q.status || q.endpointId) {
      // Delivery-level filters: find the page's events through their deliveries.
      const ids = await matchingEventIds(projectId, q);
      const pageIds = ids.slice(0, q.limit);
      const events = await Event.find({ projectId, _id: { $in: pageIds } }, { requestHash: 0 }).sort({ _id: -1 }).lean();
      res.json({
        data: await withStatuses(events),
        // From the ids, not the event documents: a missing event can't end pagination early.
        nextCursor: ids.length > q.limit ? pageIds.at(-1)! : null,
      });
      return;
    }

    const filter: Record<string, unknown> = { projectId };
    if (q.type) filter.type = q.type;
    if (q.cursor) filter._id = { $lt: q.cursor };
    // One extra row tells page() whether there is a next page.
    const rows = await Event.find(filter, { requestHash: 0 }).sort({ _id: -1 }).limit(q.limit + 1).lean();
    res.json(page(await withStatuses(rows), q.limit));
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

/**
 * Ids of the newest `limit + 1` distinct events (below the cursor) that have a delivery matching the
 * filters, newest first. The extra id only signals that another page exists.
 *
 * Deliveries are read in eventId order through the { projectId, status | endpointId, eventId } indexes,
 * a batch at a time. Sorting by eventId keeps an event's deliveries next to each other, so comparing
 * with the last id collected is enough to skip repeats. When a batch runs out before enough events
 * are found, the next batch starts strictly below the batch's last eventId: that event is already
 * collected, so its unread deliveries are skipped, and every batch makes progress.
 */
async function matchingEventIds(
  projectId: string,
  q: { limit: number; cursor?: string; status?: string; endpointId?: string; type?: string },
): Promise<string[]> {
  const want = q.limit + 1;
  const batchSize = want * 2;
  const base: Record<string, unknown> = { projectId };
  if (q.status) base.status = q.status;
  if (q.endpointId) base.endpointId = q.endpointId;
  if (q.type) base.eventType = q.type;

  const ids: string[] = [];
  let before = q.cursor;
  for (;;) {
    const batch = await Delivery.find(before ? { ...base, eventId: { $lt: before } } : base, { _id: 0, eventId: 1 })
      .sort({ eventId: -1 })
      .limit(batchSize)
      .lean();
    for (const d of batch) {
      if (d.eventId !== ids.at(-1)) ids.push(d.eventId);
      if (ids.length === want) return ids;
    }
    if (batch.length < batchSize) return ids;
    before = batch.at(-1)!.eventId;
  }
}
