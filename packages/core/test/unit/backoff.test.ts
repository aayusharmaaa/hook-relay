import { describe, expect, it } from 'vitest';
import { DEFAULT_RETRY_POLICY, backoffDelayMs, parseRetryAfter } from '../../src/backoff.js';

const policy = { baseMs: 1000, capMs: 10_000, maxAttempts: 8, minMs: 100 };

describe('backoffDelayMs', () => {
  it('grows exponentially before jitter', () => {
    const max = () => 0.999999;
    expect(backoffDelayMs(1, policy, max)).toBe(999);
    expect(backoffDelayMs(2, policy, max)).toBe(1999);
    expect(backoffDelayMs(3, policy, max)).toBe(3999);
  });

  it('never exceeds the cap', () => {
    for (let attempt = 1; attempt <= 30; attempt++) {
      expect(backoffDelayMs(attempt, policy, () => 0.999999)).toBeLessThanOrEqual(policy.capMs);
    }
  });

  it('never goes below the floor, even when jitter rolls zero', () => {
    expect(backoffDelayMs(1, policy, () => 0)).toBe(policy.minMs);
  });

  it('spreads retries out (full jitter)', () => {
    const delays = new Set(Array.from({ length: 50 }, () => backoffDelayMs(5, DEFAULT_RETRY_POLICY)));
    expect(delays.size).toBeGreaterThan(10);
  });
});

describe('parseRetryAfter', () => {
  const now = new Date('2026-12-12T10:00:00Z');

  it('reads delta-seconds', () => {
    expect(parseRetryAfter('5', now)).toBe(5000);
  });

  it('reads an HTTP date', () => {
    expect(parseRetryAfter('Sat, 12 Dec 2026 10:00:30 GMT', now)).toBe(30_000);
  });

  it('clamps very long waits to one hour', () => {
    expect(parseRetryAfter('999999', now)).toBe(60 * 60 * 1000);
  });

  it('returns null for missing or junk values', () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('soon', now)).toBeNull();
  });

  it('treats a date in the past as "now"', () => {
    expect(parseRetryAfter('Sat, 12 Dec 2026 09:00:00 GMT', now)).toBe(0);
  });
});
