import { Event } from '@hookrelay/core';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface EventTypeSummary {
  type: string;
  count24h: number;
  lastSeenAt: Date;
}

/**
 * Every event type the project has sent, with its count over the last 24 hours and when it was last
 * seen. Types that have gone quiet stay in the list with count24h 0. Sorted by count24h descending,
 * then most recently seen, then name, so the order is stable.
 *
 * `q` keeps only types starting with it. It is validated to [a-z0-9_.], so escaping "." is all it
 * takes to make it a literal, anchored prefix (which MongoDB can serve from an index).
 */
export async function listEventTypes(projectId: string, q?: string, now = new Date()): Promise<EventTypeSummary[]> {
  const typeFilter = q ? { type: { $regex: `^${q.replaceAll('.', '\\.')}` } } : {};
  const since = new Date(now.getTime() - DAY_MS);

  const [types, recent] = await Promise.all([
    // Sorting on { type, _id: -1 } matches the { projectId, type, _id: -1 } index, so $first can be
    // answered by jumping from one type to the next rather than reading every event.
    Event.aggregate<{ _id: string; lastSeenAt: Date }>([
      { $match: { projectId, ...typeFilter } },
      { $sort: { type: 1, _id: -1 } },
      { $group: { _id: '$type', lastSeenAt: { $first: '$createdAt' } } },
    ]),
    Event.aggregate<{ _id: string; n: number }>([
      { $match: { projectId, createdAt: { $gte: since }, ...typeFilter } },
      { $group: { _id: '$type', n: { $sum: 1 } } },
    ]),
  ]);

  const counts = new Map(recent.map((r) => [r._id, r.n]));
  return types
    .map((t) => ({ type: t._id, count24h: counts.get(t._id) ?? 0, lastSeenAt: t.lastSeenAt }))
    .sort(
      (a, b) =>
        b.count24h - a.count24h ||
        b.lastSeenAt.getTime() - a.lastSeenAt.getTime() ||
        (a.type < b.type ? -1 : a.type > b.type ? 1 : 0),
    );
}
