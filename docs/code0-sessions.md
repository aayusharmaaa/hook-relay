# Code0 session journal

Raw record of every Code0 interaction during development, in order. Each entry is recorded as it happens.
The 3–5 activities in [code0-log.md](code0-log.md) are written up from these entries.

## Plan

One real change per Code0 capability the assignment lists.

| # | Capability | Task | How it's verified | Status |
|---|---|---|---|---|
| 1 | Application understanding | Walk through the architecture and event flow | Read the files it cites | Done (entry 1) |
| 2 | Debugging | Fix the circuit stuck in `half_open` when the probe's worker dies (found by Code0 in entry 1) | Integration test that fails before the fix, passes after | |
| 3 | Database integration | Fix `GET /v1/events?status=` dropping results on later pages; query deliveries properly and add any index it needs | Test with 200 events where only the oldest are dead; page through all of them | |
| 4 | API creation | `GET /v1/event-types`: distinct event types with 24h counts, validated and scoped to the project | Supertest: shape, scoping, empty project | |
| 5 | Component development | Event-type filter combobox on the Events page, fed by #4 (keyboard navigable, matches the design system) | Use it in the browser; check keyboard and reduced motion | |
| 6 | Refactoring | Extract the "what happens next" decision in `deliver.ts` into a pure `decideNextState()` function | Existing tests still pass; new unit tests for the pure function | |
| 7 | Testing | Tests for the worker loop (`startWorker`, `stop()`), plus `scripts/loadtest.ts` (5,000 events, 2 workers, zero lost) | Break `stop()` on purpose and see the test fail; load test numbers in README | |

## Entries

| # | Date | Activity | Files |
|---|---|---|---|
| 1 | 2026-12-12 | Architecture | `packages/core/src/engine/*` |

---

## 1. Understand the architecture

- **When:** 2026-12-12 23:27
- **Activity:** architecture
- **Files:** `packages/core/src/engine/ingest.ts`, `claim.ts`, `deliver.ts`, `circuit.ts`, `replay.ts`

**Prompt to Code0**

> understand the architecture

**Code0's response** (summary)

Code0 traced one event end to end:

1. **Ingest** (`ingest.ts:45`): the API writes an Event and returns 202. A unique index on `(projectId, idempotencyKey)` returns the original event for a repeated key; a different body under the same key fails the request-hash check (409). Fan-out inserts one pending Delivery per subscribed endpoint. A unique index on `(eventId, endpointId)` makes an interrupted ingest safe to retry without transactions.
2. **Claim** (`claim.ts:12`): one atomic `findOneAndUpdate` takes the oldest due `pending`/`retrying` delivery, or an `in_flight` one whose lease expired. It sets `in_flight`, `leaseOwner` and a 30 s lease, so only one racing worker wins.
3. **Deliver** (`deliver.ts:49`): handles deleted, disabled and paused endpoints; checks the circuit without spending an attempt; signs with every active secret (Standard Webhooks); checks SSRF at send time; fetches with no redirects, a timeout and a 2 KB response cap; records an Attempt (30-day TTL); classifies 2xx / retryable / other 4xx / 410. All writes filter on `leaseOwner`, so a worker that lost its lease gets `lease_lost`.
4. **Circuit breaker** (`circuit.ts`): 5 consecutive failures open the circuit for 30 s; after the cooldown one worker wins the atomic move to `half_open` and sends the probe.
5. **Replay** (`replay.ts`): `updateMany` moves dead/succeeded deliveries back to pending, resets `attemptCount` and keeps `totalAttempts` for history.

It also summarised the data model, the trade-offs (at-least-once delivery, MongoDB as the queue, leases instead of locks) and the known gaps from the README.

**Issue Code0 found:**

> A circuit can get stuck in half_open. checkCircuit only ever moves open → half_open. If the probe's worker dies before recording a result, every later delivery for that endpoint sees half_open and is deferred by 2 s, over and over, and nothing moves the circuit back (packages/core/src/engine/circuit.ts:37). Deliveries are only postponed, not marked dead, so nothing is lost, but that endpoint stops receiving until it is re-enabled with PATCH status: active. One fix would be a timeout on half_open.

**What I used it for**

_To fill in: how this changed your understanding, and what you checked._

**Verified by**

_To fill in._

**Commit:** none (read-only activity)

---

<!-- Entry template
## N. <short title>

- **When:** YYYY-MM-DD HH:MM
- **Activity:** architecture | implementation | security | debugging | testing | refactoring
- **Files:** `path/to/file.ts`

**Prompt to Code0**

> exact prompt

**Code0's response**

> response, or a faithful summary if it was long

**What I used it for**

What I did with it: kept, changed, or rejected, and why.

**Verified by**

Tests run, files read, behaviour checked.

**Commit:** <hash or "none">
-->
