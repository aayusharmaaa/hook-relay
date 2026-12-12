# Worker integration tests and a no-loss / no-duplicate load test

## Context

The worker loop (`apps/worker/src/worker.ts`) has no tests of its own. The engine tests call `claimNext` and
`processDelivery` directly, so nothing checks:
- `startWorker`'s slots
- graceful `stop()`
- two worker processes sharing the queue

This adds those tests, plus a load test that pushes 5,000 deliveries through 2 workers and counts every hit
at the receiver.

## Decisions to check before approving

1. **The idle-stop test uses a 10 s idle sleep.** The production default is 500 ms. That would let a
   `stop()` that never wakes sleeping slots still finish within 1 s, and the test would prove nothing. With
   10 s, "resolves within ~1 s" only holds if the sleep really is interrupted.
2. **The load test starts both workers before ingesting.**
   - You listed "ingest 5,000 events" before "run 2 workers". If all 5,000 were queued before any worker
     ran, the "end-to-end latency" would mostly be time spent waiting in the queue: p95 would be close to
     the total run time.
   - Starting the workers first and ingesting while they run measures what a producer would see.
   - The no-loss and no-duplicate checks are the same either way.
3. **The load test uses its own throwaway database**, `hookrelay_loadtest_<random>` on the given
   `MONGO_URL`, and drops it afterwards. It never touches the app's `hookrelay` database.
4. **"Duplicate" means more than one HTTP hit at the receiver for the same `webhook-id`.** The receiver
   answers 200 instantly, so a correct run has no retries, and any second hit is a real double delivery.

## Approach

**1. `apps/worker/test/integration/worker.test.ts`.** The `integration` vitest project already picks up
`apps/*/test/integration/**`.

*Setup:*
- It imports `useTestDb` from `packages/core/test/helpers/db.ts` and `startTestReceiver` from
  `packages/core/test/helpers/receiver.ts`, without copying them.
- One receiver per file, as `engine.test.ts` does. `useTestDb` gives the file its own database and empties
  it before each test.
- It calls `startWorker` from `../../src/worker` with a `pino({ level: 'silent' })` logger and the engine
  tests' settings (`urlGuard: { allowedPrivateHosts: ['127.0.0.1'] }`, short retries).
- A small `waitFor(condition, timeoutMs)` helper polls every 20 ms.
- Every test stops its workers in a `finally`, so a failing test can't leak running slots into the next one.

*Tests:*

| Test | What it does |
|---|---|
| **Pickup** | Creates an endpoint and ingests an event, then starts a worker (`idlePollMs: 50`). Waits until the delivery is `succeeded`. Expects exactly 1 receiver hit, whose `webhook-id` is the event id, and one `Attempt` recorded with this worker's id |
| **stop() waits for in-flight work** | The receiver holds its reply for 800 ms. Once the request has arrived (the delivery is mid-flight), calls `stop()`. When `stop()` resolves, the delivery must already be `succeeded` with its attempt recorded, and `stop()` must have taken at least the rest of the 800 ms |
| **stop() interrupts idle sleeps** | `concurrency: 5`, `idlePollMs: 10_000`, empty queue. Waits 100 ms so every slot is asleep, then expects `await stop()` to take **under 1,000 ms** |
| **Two workers, no double delivery** | Ingests 200 events, then starts `worker-a` and `worker-b` (5 slots each, `idlePollMs: 50`). Waits until all 200 are `succeeded`. Expects exactly one receiver hit per `webhook-id` (200 distinct, none twice), exactly one `Attempt` per delivery, and attempts from both worker ids, which shows they really competed |
| **Crashed worker's lease is reclaimed** | Ingests an event, then sets its delivery to `in_flight` with `leaseOwner: 'crashed-worker'` and `leaseUntil` 1 s in the past. Starts a worker. Expects the delivery to become `succeeded`, one receiver hit, and the attempt's `workerId` to be the new worker's |

`apps/worker/tsconfig.json` will also include `test`, so `npm run typecheck` covers the new file (as for
the API and web tests).

**2. `scripts/loadtest.ts` and `"loadtest": "tsx scripts/loadtest.ts"` in the root `package.json`**, next to
`seed`.

1. Connect to `MONGO_URL` (default `mongodb://localhost:27017`) with the throwaway database name, and build
   the indexes (`syncIndexes`) so the run uses real query plans.
2. Start a minimal `node:http` receiver on `127.0.0.1:0`. It answers 200 at once and records, for each
   `webhook-id`, the hit count and the time of the first hit. It doesn't keep request bodies.
3. Create one endpoint (`eventTypes: ['*']`) pointing at it.
4. Start 2 workers in-process with `startWorker` (ids `load-a` and `load-b`, 10 slots each, `idlePollMs: 50`,
   30 s lease).
5. Ingest 5,000 events with `ingestEvent`, 100 at a time.
6. Poll every 250 ms until all 5,000 deliveries are `succeeded`, with a **120 s timeout**. On timeout, print
   how many are in each status.
7. `await stop()` both workers, then check:
   - **missing:** event ids never seen at the receiver
   - **duplicates:** `webhook-id`s hit more than once
   - **not succeeded:** deliveries left in any other status
   - the number of `Attempt` rows equals 5,000
8. Print:
   - total time, from the first ingest to the last delivery
   - deliveries per second
   - p50 and p95 end-to-end latency, from each event's `createdAt` to its first receiver hit
   - how the deliveries split between `load-a` and `load-b`
9. Drop the database, close the receiver and disconnect, also when the run failed. Exit with code 1 when
   anything is missing or duplicated, any delivery didn't succeed, or the timeout was hit, so the command
   itself fails.

`--events N` and `--timeout ms` override the defaults, following the same argument style as `seed.ts`.

**3. Checks that the tests can fail.** I'll break `stop()` twice, run the full suite each time, report which
tests fail, and restore it.

| Break | Change | Expected failure |
|---|---|---|
| **A: don't wake idle slots** | Remove `for (const wake of [...sleepers]) wake();` | "stop() interrupts idle sleeps" (it takes about 10 s) |
| **B: don't wait for in-flight work** | `stop()` returns without `await Promise.all(slots)` | "stop() waits for in-flight work" (the delivery is still `in_flight` when `stop()` resolves) |

## Risks

- **Timing.** The worker tests depend on timing:
  - The 800 ms and 10 s values leave wide margins.
  - `waitFor` timeouts stay under the project's 30 s test timeout.
  - The "both workers took part" check could in theory fail if one worker claimed all 200 deliveries. With
    5 slots each, both start claiming immediately, so I'm keeping it. If it ever flakes, it's the one to
    drop.
- **The load test isn't in CI.** It's a manual tool, run on demand. Its numbers depend on the machine and on
  MongoDB.
- **The idle-stop test after Break A.** It waits the full 10 s before failing, which makes that one
  deliberately broken run slower.

**Undo:** revert the commit. These are tests and a script only, with no change to runtime code.

## Verification

In Command Prompt syntax:

- `set MONGO_URL=mongodb://localhost:27017&& npx vitest run`: the full suite passes, including the 5 new
  worker tests. The two "break it on purpose" runs use this same command.
- `set MONGO_URL=mongodb://localhost:27017&& npm run loadtest`: exits 0 and prints "missing 0, duplicates 0"
  with the timing figures.

`npm run typecheck` isn't on your verification list, so the newly included worker test isn't typechecked
unless you add it.
