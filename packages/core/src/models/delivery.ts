import { Schema, model, type InferSchemaType } from 'mongoose';
import { newId } from '../ids.js';
import { deliveryStatuses } from '../schemas.js';

/**
 * One delivery = one event going to one endpoint. This collection is also the work queue:
 * workers claim due rows with an atomic findOneAndUpdate (see engine/claim.ts).
 */
const deliverySchema = new Schema(
  {
    _id: { type: String, default: () => newId('dlv') },
    projectId: { type: String, required: true },
    eventId: { type: String, required: true },
    endpointId: { type: String, required: true },
    eventType: { type: String, required: true },
    status: { type: String, enum: deliveryStatuses, default: 'pending' },
    /** Attempts in the current cycle. Reset by replay, so a replayed delivery gets a full set of retries. */
    attemptCount: { type: Number, default: 0 },
    /** Attempts across all cycles. Numbers the attempt history. */
    totalAttempts: { type: Number, default: 0 },
    replays: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    leaseOwner: { type: String, default: null },
    leaseUntil: { type: Date, default: null },
    lastStatusCode: { type: Number, default: null },
    lastError: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

// Fan-out is idempotent: one delivery per event per endpoint, however many times ingest is retried.
deliverySchema.index({ eventId: 1, endpointId: 1 }, { unique: true });
// The queue index: workers look for due rows by status, oldest first.
deliverySchema.index({ status: 1, nextAttemptAt: 1 });
// Crashed-worker recovery scans in-flight rows by lease expiry.
deliverySchema.index({ status: 1, leaseUntil: 1 });
deliverySchema.index({ projectId: 1, status: 1, _id: -1 });
deliverySchema.index({ endpointId: 1, status: 1 });
// GET /v1/events?status= / ?endpointId=: walk matching deliveries in event order, paging on eventId.
deliverySchema.index({ projectId: 1, status: 1, eventId: -1 });
deliverySchema.index({ projectId: 1, endpointId: 1, eventId: -1 });

export type DeliveryDoc = InferSchemaType<typeof deliverySchema> & { _id: string; createdAt: Date; updatedAt: Date };
export const Delivery = model('Delivery', deliverySchema);
