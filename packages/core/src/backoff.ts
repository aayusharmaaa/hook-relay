export interface RetryPolicy {
  /** Delay before the first retry, in ms. */
  baseMs: number;
  /** Upper bound on any single delay, in ms. */
  capMs: number;
  /** Total attempts, including the first. */
  maxAttempts: number;
  /** Lower bound so full jitter never schedules an instant retry. */
  minMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  baseMs: 2_000,
  capMs: 60_000,
  maxAttempts: 8,
  minMs: 250,
};

/** Retry-After values above this are clamped, so a receiver can't park a delivery for days. */
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * Exponential backoff with "full jitter" (AWS Architecture Blog, 2015):
 * delay = random(0, min(cap, base * 2^(attempt - 1)))
 * Jitter spreads retries out so a recovering receiver isn't hit by every retry at once.
 *
 * @param attempt the attempt that just failed, starting at 1
 */
export function backoffDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  const exp = Math.min(policy.capMs, policy.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.max(policy.minMs, Math.floor(random() * exp));
}

/** Parses Retry-After as either delta-seconds or an HTTP date. Returns ms, or null if absent or invalid. */
export function parseRetryAfter(value: string | null | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS);
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.min(Math.max(0, date - now.getTime()), MAX_RETRY_AFTER_MS);
}
