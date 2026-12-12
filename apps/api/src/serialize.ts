/** Maps Mongo's `_id` to `id` for API responses. */
export function withId<T extends { _id: string }>(doc: T): Omit<T, '_id'> & { id: string } {
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
}

/**
 * Builds a cursor page. Pass up to `limit + 1` items: the extra one only signals that another page
 * exists, so the last page always has nextCursor null (no trailing empty page).
 */
export function page<T extends { id: string }>(items: T[], limit: number) {
  const data = items.slice(0, limit);
  return {
    data,
    nextCursor: items.length > limit ? (data.at(-1)?.id ?? null) : null,
  };
}
