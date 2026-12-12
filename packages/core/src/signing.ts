import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signing compatible with the Standard Webhooks spec (standardwebhooks.com):
 *
 *   webhook-id:        evt_...              (same on every retry, receivers dedupe on it)
 *   webhook-timestamp: 1765555200           (unix seconds)
 *   webhook-signature: v1,<base64 HMAC-SHA256(secret, `${id}.${timestamp}.${body}`)>
 *
 * Several signatures can be sent space-separated during secret rotation.
 */

const SECRET_PREFIX = 'whsec_';
export const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

export function generateSecret(): string {
  return SECRET_PREFIX + randomBytes(24).toString('base64');
}

function secretBytes(secret: string): Buffer {
  const raw = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  return Buffer.from(raw, 'base64');
}

export function sign(secret: string, msgId: string, timestamp: number, body: string): string {
  const mac = createHmac('sha256', secretBytes(secret)).update(`${msgId}.${timestamp}.${body}`).digest('base64');
  return `v1,${mac}`;
}

export interface SignedHeaders {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
}

export function buildSignedHeaders(
  secrets: string[],
  msgId: string,
  body: string,
  now: Date = new Date(),
): SignedHeaders {
  if (secrets.length === 0) throw new Error('At least one secret is required to sign a webhook');
  const timestamp = Math.floor(now.getTime() / 1000);
  return {
    'webhook-id': msgId,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': secrets.map((s) => sign(s, msgId, timestamp, body)).join(' '),
  };
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'missing_headers' | 'invalid_timestamp' | 'timestamp_out_of_range' | 'no_matching_signature' };

/** Receiver-side verification. Uses a constant-time compare so timing can't leak the signature. */
export function verify(
  secret: string,
  headers: { id?: string; timestamp?: string; signature?: string },
  body: string,
  now: Date = new Date(),
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
): VerifyResult {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing_headers' };

  const ts = Number(timestamp);
  if (!Number.isInteger(ts)) return { ok: false, reason: 'invalid_timestamp' };
  if (Math.abs(now.getTime() / 1000 - ts) > toleranceSeconds) {
    return { ok: false, reason: 'timestamp_out_of_range' };
  }

  const expected = Buffer.from(sign(secret, id, ts, body));
  const matched = signature.split(' ').some((candidate) => {
    const got = Buffer.from(candidate);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  return matched ? { ok: true } : { ok: false, reason: 'no_matching_signature' };
}
