# Code0 development log

Five development activities done with the **Code0 VS Code extension**, one per capability. Each lists what I asked, what Code0 produced, what I checked myself, and what changed.

The full record of every session, with exact prompts, Code0's plans and my review questions, is in [code0-sessions.md](code0-sessions.md).

| #   | Capability                            | Activity                                                | Commits                                                                                                                                                                                                                |
| --- | ------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Application understanding + debugging | Found and fixed a circuit breaker that could stay stuck | [`36e0745`](https://github.com/aayusharmaaa/hook-relay/commit/36e0745)                                                                                                                                                 |
| 2   | Database integration                  | Fixed filtered event lists skipping results             | [`f1ae2aa`](https://github.com/aayusharmaaa/hook-relay/commit/f1ae2aa)                                                                                                                                                 |
| 3   | API creation                          | `GET /v1/event-types` with 24-hour counts               | [`f204e8c`](https://github.com/aayusharmaaa/hook-relay/commit/f204e8c), [`863f4ec`](https://github.com/aayusharmaaa/hook-relay/commit/863f4ec), [`e2e9bb0`](https://github.com/aayusharmaaa/hook-relay/commit/e2e9bb0) |
| 4   | Component development                 | Event-type combobox on the Events page                  | [`66af57e`](https://github.com/aayusharmaaa/hook-relay/commit/66af57e), [`6704833`](https://github.com/aayusharmaaa/hook-relay/commit/6704833), [`9d8b5bb`](https://github.com/aayusharmaaa/hook-relay/commit/9d8b5bb) |
| 5   | Testing                               | Worker tests and a 5,000-event load test                | [`05276b6`](https://github.com/aayusharmaaa/hook-relay/commit/05276b6), [`bfd2aea`](https://github.com/aayusharmaaa/hook-relay/commit/bfd2aea)                                                                         |

In every activity Code0 planned before changing code, and every fix was proven by breaking the code on purpose and watching a test fail.

---

## 1. Understanding the engine, then fixing the bug it found

**Goal:** learn how one event travels through the system before changing anything.

**What I asked Code0:**

> understand the architecture

**What Code0 produced:** a walkthrough of one event, ingest → atomic claim with a lease → deliver → retry or dead letter, with file and line references. It also found a bug: if the worker sending a circuit breaker's probe dies, the circuit stays `half_open` forever and that endpoint never receives again.

I then asked Code0 to fix it:

> You found that a circuit can get stuck in half_open if the probe's worker dies before recording a result. Fix it: store a probe deadline … if the deadline has passed, let exactly one worker take over the probe with an atomic updateOne …

**What Code0 produced:** a 30-second probe deadline stored in the existing `openUntil` field (no schema change), an atomic takeover, and 4 tests, including 10 workers racing for an expired probe where exactly one wins.

**What I verified myself:**

- `circuit.ts:37`: nothing ever moved a circuit out of `half_open`
- 3 of the new tests fail on the old `circuit.ts`
- CI passed on the commit, and my own full test run includes these tests

**Outcome:** kept as written. Circuits already stuck recover on their next check without a migration.

---

## 2. Filtered event lists skipping results

**Goal:** `GET /v1/events?status=` only looked at the newest `limit × 5` deliveries, so matching events could silently drop off later pages.

**What I asked Code0:** to rewrite the query so filtering and cursor pagination are correct for any amount of data, choose between an aggregation and an indexed scan, and add a test with 200 events where only the 30 oldest are dead.

**What Code0 produced:** a plan that rejected the aggregation (every page would read every older matching delivery) in favour of a batched scan on new `eventId` indexes.

**What I verified myself:** I questioned the plan twice before approving.

1. I asked about an event with several matching deliveries, and about a full last page. Code0 found the planned test would never catch the first, and that the second was a real bug on all three list endpoints: "Load more" fetched an empty page. It widened the fix to the shared `page()` helper.
2. I worked out that its batch-boundary test could never reach the boundary code. Code0 confirmed this, and corrected my suggested check: changing `$lt` to `$lte` only fails when one event fills a whole batch. It redesigned the test so that it does.

Code0 also reported that my original 200-event test didn't reproduce the bug, and added two tests that do. Breaking the code 3 ways failed the tests each time; the old route fails 5 of them. My own run: 109/109.

**Outcome:** correct paging for any data size, and no empty trailing pages on any list.

---

## 3. A new API route

**Goal:** let the dashboard suggest real event types instead of making users type them from memory.

**What I asked Code0:**

> Add GET /v1/event-types to the API, returning the project's distinct event types with their 24h count and last-seen time, sorted by count descending … Accept an optional ?q= prefix filter, validated with Zod … Add Supertest tests for correct counts, scoping to my project, an empty project returning [], and q filtering.

**What Code0 produced:** a Zod schema, a `createdAt` index, a two-aggregation service and the router, plus 6 tests. On its own it ran `explain()` to show the type list reads one index key per type, not per event, and proved the `.` escaping matters by removing it and watching the prefix test fail.

**What I verified myself:**

- `?q=` only allows `[a-z0-9_.]`, so escaping `.` is enough for a safe regex
- My own run: 115/115

**Outcome:** kept as written. Types with no events in 24 hours still appear with a count of 0, which the dropdown in activity 4 needs.

---

## 4. A combobox component

**Goal:** replace the free-text type filter on the Events page with an accessible dropdown fed by activity 3.

**What I asked Code0:** a WAI-ARIA combobox with debounced suggestions, counts, free-text Enter, a clear button and loading, empty and error states, with the keyboard logic in a pure reducer that is unit-tested and then broken on purpose.

**What Code0 produced:** a plan with four behaviour decisions for me to approve, then a reducer with 17 tests, a debounced query hook and the component.

**What I verified myself:**

- Before approving, I checked the plan against the code and raised two gaps: an empty `q` would get a 400 from the API, and reporting changes up while syncing them down could loop. The build handles both
- Breaking the reducer: no wrap-around fails 2 of 17 tests; Enter ignoring free text fails 4
- In the browser: counts, arrow keys wrapping, Enter, ×, free text, Esc, and the error state with the API stopped
- Typecheck, build and ESLint clean; 132/132 tests

**Outcome:** kept. One minor quirk left as is: pressing ↓ before the suggestions have loaded highlights nothing.

---

## 5. Worker tests and a load test

**Goal:** the worker loop had no tests of its own, and nothing proved the "nothing lost, nothing duplicated" claim at volume.

**What I asked Code0:** worker integration tests (pickup, graceful `stop()`, two workers, a crashed worker's lease) and `scripts/loadtest.ts` sending 5,000 events through 2 workers and counting receiver hits per `webhook-id`.

**What Code0 produced:** 5 worker tests and `npm run loadtest`. Its plan made the idle-stop test use a 10-second sleep, because at the 500 ms default a `stop()` that never wakes sleeping slots would still pass.

**What I verified myself:**

- Breaking `stop()`: not waking idle slots made it take 9.9 s and the idle test failed; not waiting for in-flight work failed the in-flight test
- Load test, two runs: 5,000 delivered, 0 missing, 0 duplicates, work split almost evenly between the workers
- Typecheck and ESLint, which Code0 couldn't run: clean; 137/137 tests

**Outcome:** kept. Code0 also flagged that delivery runs at only 68–80 per second while ingest runs at about 210, so a backlog builds. It's listed under known limitations in the README.
