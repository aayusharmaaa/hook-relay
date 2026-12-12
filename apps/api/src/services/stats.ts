import { Attempt, Delivery, Event } from '@hookrelay/core';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface EndpointHealth {
  attempts24h: number;
  successRate24h: number | null;
  dead: number;
  backlog: number;
}

/** Per-endpoint numbers for the endpoint list and overview. */
export async function endpointHealth(projectId: string, now = new Date()): Promise<Map<string, EndpointHealth>> {
  const since = new Date(now.getTime() - DAY_MS);
  const [attempts, deliveries] = await Promise.all([
    Attempt.aggregate<{ _id: string; total: number; ok: number }>([
      { $match: { projectId, at: { $gte: since } } },
      {
        $group: {
          _id: '$endpointId',
          total: { $sum: 1 },
          ok: { $sum: { $cond: [{ $eq: ['$outcome', 'success'] }, 1, 0] } },
        },
      },
    ]),
    Delivery.aggregate<{ _id: { endpointId: string; status: string }; n: number }>([
      { $match: { projectId, status: { $in: ['dead', 'pending', 'retrying', 'in_flight'] } } },
      { $group: { _id: { endpointId: '$endpointId', status: '$status' }, n: { $sum: 1 } } },
    ]),
  ]);

  const map = new Map<string, EndpointHealth>();
  const get = (id: string) => {
    let h = map.get(id);
    if (!h) {
      h = { attempts24h: 0, successRate24h: null, dead: 0, backlog: 0 };
      map.set(id, h);
    }
    return h;
  };
  for (const a of attempts) {
    const h = get(a._id);
    h.attempts24h = a.total;
    h.successRate24h = a.total ? a.ok / a.total : null;
  }
  for (const d of deliveries) {
    const h = get(d._id.endpointId);
    if (d._id.status === 'dead') h.dead += d.n;
    else h.backlog += d.n;
  }
  return map;
}

/** Everything the Overview page needs, in one call. */
export async function overview(projectId: string, now = new Date()) {
  const since = new Date(now.getTime() - DAY_MS);
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);

  const [events24h, statusCounts, attemptTotals, latencies, throughput] = await Promise.all([
    Event.countDocuments({ projectId, createdAt: { $gte: since } }),
    Delivery.aggregate<{ _id: string; n: number }>([
      { $match: { projectId } },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]),
    Attempt.aggregate<{ total: number; ok: number }>([
      { $match: { projectId, at: { $gte: since } } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          ok: { $sum: { $cond: [{ $eq: ['$outcome', 'success'] }, 1, 0] } },
        },
      },
    ]),
    // p95 latency of successful attempts. Sorting on the server keeps this one query.
    Attempt.aggregate<{ p95: number | null }>([
      { $match: { projectId, at: { $gte: since }, outcome: 'success' } },
      { $sort: { durationMs: 1 } },
      { $group: { _id: null, all: { $push: '$durationMs' } } },
      {
        $project: {
          p95: {
            $arrayElemAt: ['$all', { $floor: { $multiply: [0.95, { $subtract: [{ $size: '$all' }, 1] }] } }],
          },
        },
      },
    ]),
    // Attempts per minute over the last hour, split by outcome, for the chart.
    Attempt.aggregate<{ _id: { minute: Date; outcome: string }; n: number }>([
      { $match: { projectId, at: { $gte: hourAgo } } },
      {
        $group: {
          _id: { minute: { $dateTrunc: { date: '$at', unit: 'minute' } }, outcome: '$outcome' },
          n: { $sum: 1 },
        },
      },
    ]),
  ]);

  const byStatus = Object.fromEntries(statusCounts.map((s) => [s._id, s.n])) as Record<string, number>;
  const totals = attemptTotals[0];

  const buckets = new Map<number, { minute: string; succeeded: number; retried: number; failed: number }>();
  const startMinute = Math.floor(hourAgo.getTime() / 60_000) * 60_000;
  for (let t = startMinute + 60_000; t <= now.getTime(); t += 60_000) {
    buckets.set(t, { minute: new Date(t).toISOString(), succeeded: 0, retried: 0, failed: 0 });
  }
  for (const row of throughput) {
    const b = buckets.get(new Date(row._id.minute).getTime());
    if (!b) continue;
    if (row._id.outcome === 'success') b.succeeded += row.n;
    else if (row._id.outcome === 'retry') b.retried += row.n;
    else b.failed += row.n;
  }

  return {
    events24h,
    attempts24h: totals?.total ?? 0,
    successRate24h: totals?.total ? totals.ok / totals.total : null,
    p95LatencyMs: latencies[0]?.p95 ?? null,
    deliveries: {
      pending: byStatus.pending ?? 0,
      inFlight: byStatus.in_flight ?? 0,
      retrying: byStatus.retrying ?? 0,
      succeeded: byStatus.succeeded ?? 0,
      dead: byStatus.dead ?? 0,
    },
    throughput: [...buckets.values()],
  };
}
