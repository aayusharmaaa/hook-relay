import { Schema, model, type InferSchemaType } from 'mongoose';
import { newId } from '../ids.js';

export const endpointStatuses = ['active', 'paused', 'disabled'] as const;
export const circuitStates = ['closed', 'open', 'half_open'] as const;

const secretSchema = new Schema(
  {
    value: { type: String, required: true },
    createdAt: { type: Date, required: true },
    /** null = current secret. During rotation the old secret gets an expiry and keeps signing until then. */
    expiresAt: { type: Date, default: null },
  },
  { _id: false },
);

const endpointSchema = new Schema(
  {
    _id: { type: String, default: () => newId('ep') },
    projectId: { type: String, required: true },
    url: { type: String, required: true },
    description: { type: String, default: '' },
    eventTypes: { type: [String], default: ['*'] },
    secrets: { type: [secretSchema], required: true, select: false },
    status: { type: String, enum: endpointStatuses, default: 'active' },
    disabledReason: { type: String, default: null },
    circuit: {
      state: { type: String, enum: circuitStates, default: 'closed' },
      failures: { type: Number, default: 0 },
      openUntil: { type: Date, default: null },
    },
  },
  { timestamps: true, versionKey: false },
);

endpointSchema.index({ projectId: 1, createdAt: -1 });

export type EndpointDoc = InferSchemaType<typeof endpointSchema> & { _id: string };
export const Endpoint = model('Endpoint', endpointSchema);

/** Secrets that should sign outgoing requests right now. */
export function activeSecrets(
  secrets: { value: string; expiresAt?: Date | null }[],
  now: Date = new Date(),
): string[] {
  return secrets.filter((s) => !s.expiresAt || s.expiresAt > now).map((s) => s.value);
}
