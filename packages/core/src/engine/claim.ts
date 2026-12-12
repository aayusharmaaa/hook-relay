import { Delivery, type DeliveryDoc } from '../models/delivery.js';

/**
 * Claims the oldest due delivery for this worker, or returns null if nothing is due.
 *
 * MongoDB applies findOneAndUpdate to one document atomically, so when two workers race
 * for the same row only one matches the filter and wins. The other gets the next row.
 *
 * The second $or branch is crash recovery: a delivery stuck "in_flight" whose lease has
 * expired belonged to a worker that died, so another worker may take it.
 */
export async function claimNext(workerId: string, leaseMs: number, now: Date = new Date()): Promise<DeliveryDoc | null> {
  return Delivery.findOneAndUpdate(
    {
      $or: [
        { status: { $in: ['pending', 'retrying'] }, nextAttemptAt: { $lte: now } },
        { status: 'in_flight', leaseUntil: { $lt: now } },
      ],
    },
    {
      $set: {
        status: 'in_flight',
        leaseOwner: workerId,
        leaseUntil: new Date(now.getTime() + leaseMs),
      },
    },
    { sort: { nextAttemptAt: 1 }, new: true },
  ).lean<DeliveryDoc>();
}
