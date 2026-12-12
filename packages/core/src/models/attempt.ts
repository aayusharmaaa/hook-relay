import { Schema, model, type InferSchemaType } from 'mongoose';
import { newId } from '../ids.js';

export const ATTEMPT_RETENTION_DAYS = 30;
export const MAX_STORED_BODY_BYTES = 2048;

/** Every HTTP attempt, kept for 30 days: the "flight recorder" behind the delivery timeline. */
const attemptSchema = new Schema(
  {
    _id: { type: String, default: () => newId('att') },
    projectId: { type: String, required: true },
    deliveryId: { type: String, required: true },
    eventId: { type: String, required: true },
    endpointId: { type: String, required: true },
    n: { type: Number, required: true },
    url: { type: String, required: true },
    requestHeaders: { type: Schema.Types.Mixed, default: {} },
    responseStatus: { type: Number, default: null },
    responseHeaders: { type: Schema.Types.Mixed, default: {} },
    responseBody: { type: String, default: null },
    durationMs: { type: Number, required: true },
    error: { type: String, default: null },
    outcome: { type: String, enum: ['success', 'retry', 'fail', 'gone'], required: true },
    workerId: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { versionKey: false, minimize: false },
);

attemptSchema.index({ deliveryId: 1, n: 1 });
attemptSchema.index({ projectId: 1, at: -1 });
attemptSchema.index({ endpointId: 1, at: -1 });
attemptSchema.index({ at: 1 }, { expireAfterSeconds: ATTEMPT_RETENTION_DAYS * 24 * 60 * 60 });

export type AttemptDoc = InferSchemaType<typeof attemptSchema> & { _id: string };
export const Attempt = model('Attempt', attemptSchema);
