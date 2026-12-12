import { describe, expect, it } from 'vitest';
import { buildSignedHeaders, generateSecret, sign, verify } from '../../src/signing.js';

const now = new Date('2026-12-12T10:00:00Z');
const body = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', data: { amount: 4200 } });

function headersFor(secret: string | string[], at = now) {
  const h = buildSignedHeaders(Array.isArray(secret) ? secret : [secret], 'evt_1', body, at);
  return { id: h['webhook-id'], timestamp: h['webhook-timestamp'], signature: h['webhook-signature'] };
}

describe('signing', () => {
  const secret = generateSecret();

  it('generates whsec_ secrets with 24 random bytes', () => {
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{32}$/);
    expect(generateSecret()).not.toBe(secret);
  });

  it('matches the Standard Webhooks reference vector', () => {
    // From the Standard Webhooks spec test suite.
    const signature = sign(
      'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
      'msg_p5jXN8AQM9LWM0D4loKWxJek',
      1614265330,
      '{"test": 2432232314}',
    );
    expect(signature).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('accepts a correctly signed request', () => {
    expect(verify(secret, headersFor(secret), body, now)).toEqual({ ok: true });
  });

  it('rejects a tampered body', () => {
    expect(verify(secret, headersFor(secret), body.replace('4200', '1'), now)).toEqual({
      ok: false,
      reason: 'no_matching_signature',
    });
  });

  it('rejects the wrong secret', () => {
    expect(verify(generateSecret(), headersFor(secret), body, now).ok).toBe(false);
  });

  it('rejects a timestamp older than 5 minutes (replay attack)', () => {
    const old = new Date(now.getTime() - 6 * 60 * 1000);
    expect(verify(secret, headersFor(secret, old), body, now)).toEqual({ ok: false, reason: 'timestamp_out_of_range' });
  });

  it('rejects missing headers', () => {
    expect(verify(secret, { id: 'evt_1' }, body, now)).toEqual({ ok: false, reason: 'missing_headers' });
  });

  it('signs with every active secret during rotation, so either one verifies', () => {
    const oldSecret = generateSecret();
    const newSecret = generateSecret();
    const h = headersFor([oldSecret, newSecret]);
    expect(h.signature.split(' ')).toHaveLength(2);
    expect(verify(oldSecret, h, body, now).ok).toBe(true);
    expect(verify(newSecret, h, body, now).ok).toBe(true);
  });
});
