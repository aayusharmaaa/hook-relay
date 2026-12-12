import { Schema, model, type InferSchemaType } from 'mongoose';
import { newId } from '../ids.js';

/**
 * API keys are stored as a SHA-256 hash, like GitHub tokens: the full key is shown once at creation.
 * `prefix` (the first characters of the key) is stored in clear text so a key can be found
 * without scanning, and shown in the dashboard to tell keys apart.
 */
const apiKeySchema = new Schema(
  {
    _id: { type: String, default: () => newId('key') },
    projectId: { type: String, required: true, index: true },
    name: { type: String, required: true, maxlength: 60 },
    prefix: { type: String, required: true, unique: true },
    keyHash: { type: String, required: true, select: false },
    lastUsedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

export type ApiKeyDoc = InferSchemaType<typeof apiKeySchema> & { _id: string };
export const ApiKey = model('ApiKey', apiKeySchema);
