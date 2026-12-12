import { claimNext, processDelivery, type DeliveryContext } from '@hookrelay/core';
import type { Logger } from 'pino';

export interface WorkerOptions extends DeliveryContext {
  /** Deliveries this process sends at the same time. */
  concurrency: number;
  leaseMs: number;
  /** Sleep when the queue is empty. */
  idlePollMs: number;
  logger: Logger;
}

/**
 * The worker loop. Each of `concurrency` slots claims a delivery, sends it, and claims the next.
 * When there is nothing due, a slot sleeps for idlePollMs before asking again.
 *
 * stop() stops claiming new work and resolves once in-flight deliveries finish, so a deploy
 * or `docker compose stop` never abandons a request half-way. (If the process is killed
 * outright, the lease expires and another worker picks the delivery up.)
 */
export function startWorker(opts: WorkerOptions) {
  let running = true;
  const sleepers = new Set<() => void>();

  // An interruptible sleep, so stop() doesn't wait out every slot's idle poll.
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        sleepers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      sleepers.add(done);
    });

  async function slot(index: number) {
    while (running) {
      try {
        const delivery = await claimNext(opts.workerId, opts.leaseMs);
        if (!delivery) {
          await sleep(opts.idlePollMs);
          continue;
        }
        const result = await processDelivery(delivery, opts);
        opts.logger.info(
          { slot: index, delivery: delivery._id, event: delivery.eventId, endpoint: delivery.endpointId, result },
          'delivery processed',
        );
      } catch (err) {
        // A database blip shouldn't kill the worker. The delivery's lease will expire and it will be retried.
        opts.logger.error({ err, slot: index }, 'worker slot error');
        await sleep(1_000);
      }
    }
  }

  const slots = Array.from({ length: opts.concurrency }, (_, i) => slot(i));
  opts.logger.info({ workerId: opts.workerId, concurrency: opts.concurrency }, 'worker started');

  return {
    async stop() {
      running = false;
      for (const wake of [...sleepers]) wake();
      await Promise.all(slots);
    },
  };
}
