/**
 * Decides what a delivery attempt's result means.
 *
 *  - success:   2xx
 *  - retry:     the receiver may recover (5xx, 408, 429, timeouts, connection errors)
 *  - fail:      retrying won't help (most 4xx, redirects we refuse to follow, SSRF blocks)
 *  - gone:      410 Gone, the receiver asked us to stop: fail and disable the endpoint
 */
export type AttemptOutcome = 'success' | 'retry' | 'fail' | 'gone';

export function classifyStatus(status: number): AttemptOutcome {
  if (status >= 200 && status < 300) return 'success';
  if (status === 410) return 'gone';
  if (status === 408 || status === 429 || status >= 500) return 'retry';
  return 'fail'; // 1xx/3xx/other 4xx
}

/** Network-level failures (DNS, refused connection, reset, timeout) are always worth retrying. */
export function classifyError(): AttemptOutcome {
  return 'retry';
}

/** Failures that count against the endpoint's circuit breaker: the receiver looks unhealthy. */
export function countsAsEndpointFailure(outcome: AttemptOutcome): boolean {
  return outcome === 'retry';
}
