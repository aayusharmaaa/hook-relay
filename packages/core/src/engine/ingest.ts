import { createHash } from 'node:crypto';
import { mongo } from 'mongoose';
import { Delivery } from '../models/delivery.js';
import { Endpoint } from '../models/endpoint.js';
import { Event, type EventDoc } from '../models/event.js';
import { matchesEventType } from '../match.js';

export class IdempotencyConflictError extends Error {
  constructor() {
    super('This Idempotency-Key was already used with a different request body');
    this.name = 'IdempotencyConflictError';
  }
}

export interface IngestInput {
  projectId: string;
  idempotencyKey: string;
  type: string;
  payload: Record<string, unknown>;
  /** Deliver to this endpoint only, ignoring subscriptions. Used by "Send test event". */
  onlyEndpointId?: string;
}

export interface IngestResult {
  event: EventDoc;
  /** false when the key was seen before and the existing event was returned. */
  created: boolean;
  deliveries: number;
}

const isDuplicateKey = (err: unknown) => err instanceof mongo.MongoServerError && err.code === 11000;

export function requestHash(type: string, payload: unknown): string {
  return createHash('sha256').update(JSON.stringify({ type, payload })).digest('hex');
}

/**
 * Stores an event and fans it out to every subscribed endpoint, safely repeatable.
 *
 * No transaction is needed. The unique index on (projectId, idempotencyKey) stops a second
 * event, and the unique index on (eventId, endpointId) stops a second delivery. If the process
 * dies between the two writes, the client's retry finds the existing event and re-runs fan-out,
 * which only fills in the missing deliveries.
 */
export async function ingestEvent(input: IngestInput): Promise<IngestResult> {
  const hash = requestHash(input.type, input.payload);
  let created = true;
  let event: EventDoc;

  try {
    event = (
      await Event.create({
        projectId: input.projectId,
        idempotencyKey: input.idempotencyKey,
        type: input.type,
        payload: input.payload,
        requestHash: hash,
      })
    ).toObject() as EventDoc;
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    created = false;
    const existing = await Event.findOne({ projectId: input.projectId, idempotencyKey: input.idempotencyKey }).lean<EventDoc>();
    if (!existing) throw err;
    if (existing.requestHash !== hash) throw new IdempotencyConflictError();
    event = existing;
  }

  const deliveries = await fanOut(event, input.onlyEndpointId);
  return { event, created, deliveries };
}

/** Creates any missing deliveries for an event. Returns how many deliveries the event has in total. */
export async function fanOut(event: EventDoc, onlyEndpointId?: string): Promise<number> {
  const endpoints = await Endpoint.find(
    onlyEndpointId
      ? { _id: onlyEndpointId, projectId: event.projectId }
      : { projectId: event.projectId, status: { $in: ['active', 'paused'] } },
    { _id: 1, eventTypes: 1 },
  ).lean();

  const targets = onlyEndpointId ? endpoints : endpoints.filter((ep) => matchesEventType(ep.eventTypes, event.type));
  if (targets.length === 0) return 0;

  const now = new Date();
  try {
    await Delivery.insertMany(
      targets.map((ep) => ({
        projectId: event.projectId,
        eventId: event._id,
        endpointId: ep._id,
        eventType: event.type,
        status: 'pending',
        nextAttemptAt: now,
      })),
      { ordered: false },
    );
  } catch (err) {
    // Duplicates mean those deliveries already exist from an earlier, interrupted ingest. Anything else is real.
    const writeErrors = (err as { writeErrors?: { code?: number; err?: { code?: number } }[] }).writeErrors;
    const onlyDuplicates =
      Array.isArray(writeErrors) && writeErrors.every((e) => (e.code ?? e.err?.code) === 11000);
    if (!onlyDuplicates && !isDuplicateKey(err)) throw err;
  }
  return Delivery.countDocuments({ eventId: event._id });
}
