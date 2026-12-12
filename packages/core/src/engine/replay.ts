import { Delivery } from '../models/delivery.js';

/**
 * Puts finished deliveries back in the queue. History is kept: attempts continue numbering
 * from where they left off, but the retry budget (attemptCount) starts again from zero.
 * Deliveries currently in flight are never touched.
 */
export async function replayDeliveries(filter: {
  projectId: string;
  deliveryIds?: string[];
  endpointId?: string;
  statuses?: ('dead' | 'succeeded')[];
}): Promise<number> {
  const query: Record<string, unknown> = {
    projectId: filter.projectId,
    status: { $in: filter.statuses ?? ['dead', 'succeeded'] },
  };
  if (filter.deliveryIds) query._id = { $in: filter.deliveryIds };
  if (filter.endpointId) query.endpointId = filter.endpointId;

  const res = await Delivery.updateMany(query, {
    $set: {
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: new Date(),
      completedAt: null,
      lastError: null,
      leaseOwner: null,
      leaseUntil: null,
    },
    $inc: { replays: 1 },
  });
  return res.modifiedCount;
}
