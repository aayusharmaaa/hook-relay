import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ApiKey } from '@hookrelay/core';

const BCRYPT_ROUNDS = 12;
export const API_KEY_PREFIX = 'hr_live_';
const STORED_PREFIX_LENGTH = API_KEY_PREFIX.length + 8;

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

export interface TokenClaims {
  sub: string;
}

export function signToken(userId: string, secret: string, expiresIn: string): string {
  return jwt.sign({ sub: userId } satisfies TokenClaims, secret, {
    expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
  });
}

export function verifyToken(token: string, secret: string): TokenClaims | null {
  try {
    const decoded = jwt.verify(token, secret);
    return typeof decoded === 'object' && typeof decoded.sub === 'string' ? { sub: decoded.sub } : null;
  } catch {
    return null;
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Creates a key. The plain key is returned once and never stored. */
export async function createApiKey(projectId: string, name: string) {
  const key = API_KEY_PREFIX + randomBytes(24).toString('base64url');
  const doc = await ApiKey.create({
    projectId,
    name,
    prefix: key.slice(0, STORED_PREFIX_LENGTH),
    keyHash: sha256(key),
  });
  return { key, doc };
}

/** Finds the active key matching a presented secret, comparing hashes in constant time. */
export async function findApiKey(presented: string) {
  if (!presented.startsWith(API_KEY_PREFIX) || presented.length < STORED_PREFIX_LENGTH + 8) return null;
  const doc = await ApiKey.findOne({ prefix: presented.slice(0, STORED_PREFIX_LENGTH), revokedAt: null })
    .select('+keyHash')
    .lean();
  if (!doc) return null;
  const a = Buffer.from(sha256(presented), 'hex');
  const b = Buffer.from(doc.keyHash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  // Best-effort usage timestamp; not worth failing a request over.
  ApiKey.updateOne({ _id: doc._id }, { $set: { lastUsedAt: new Date() } }).catch(() => undefined);
  return doc;
}
