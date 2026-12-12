import { Schema, model, type InferSchemaType } from 'mongoose';
import { newId } from '../ids.js';

const userSchema = new Schema(
  {
    _id: { type: String, default: () => newId('usr') },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, lowercase: true, trim: true, unique: true },
    passwordHash: { type: String, required: true, select: false },
  },
  { timestamps: true, versionKey: false },
);

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: string };
export const User = model('User', userSchema);
