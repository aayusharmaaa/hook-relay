import { Schema, model, type InferSchemaType } from 'mongoose';
import { newId } from '../ids.js';

const eventSchema = new Schema(
  {
    _id: { type: String, default: () => newId('evt') },
    projectId: { type: String, required: true },
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    idempotencyKey: { type: String, required: true },
    /** SHA-256 of type + payload, to reject reuse of a key with a different body. */
    requestHash: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, minimize: false },
);

// The idempotency guarantee: one event per key per project, enforced by the database.
eventSchema.index({ projectId: 1, idempotencyKey: 1 }, { unique: true });
eventSchema.index({ projectId: 1, _id: -1 });
eventSchema.index({ projectId: 1, type: 1, _id: -1 });
// Time-window counts (event types' count24h, the overview's events24h).
eventSchema.index({ projectId: 1, createdAt: -1 });

export type EventDoc = InferSchemaType<typeof eventSchema> & { _id: string; createdAt: Date };
export const Event = model('Event', eventSchema);
