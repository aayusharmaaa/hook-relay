/** Maps Mongo's `_id` to `id` for API responses. */
export function withId<T extends { _id: string }>(doc: T): Omit<T, '_id'> & { id: string } {
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
}

export function page<T extends { id: string }>(items: T[], limit: number) {
  return {
    data: items,
    nextCursor: items.length === limit ? (items.at(-1)?.id ?? null) : null,
  };
}
