/**
 * Does an endpoint subscribed to `filters` want an event of `type`?
 *   "*"                 every event
 *   "payment.succeeded" exactly that type
 *   "payment.*"         payment.succeeded, payment.refund.created, ...
 */
export function matchesEventType(filters: string[], type: string): boolean {
  return filters.some((filter) => {
    if (filter === '*') return true;
    if (filter.endsWith('.*')) return type.startsWith(filter.slice(0, -1));
    return filter === type;
  });
}
