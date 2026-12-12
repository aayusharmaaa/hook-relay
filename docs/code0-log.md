# Building HookRelay with Code0

After the first scaffold, every engineering change to HookRelay went through Code0, the AI coding extension for VS Code. This document covers five of those sessions, each organised around four questions:

1. **What I asked Code0 to do**
2. **How it helped**
3. **What I verified myself**
4. **What came out of it**

Each one links to evidence you can check yourself: the plan Code0 wrote before touching code, the notes it kept in its own memory, the commits, and terminal output from tests I re-ran.

| #   | Activity                                                                    | In one line                                                                      | Evidence                               |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
| 1   | [Repository architecture analysis](#1-repository-architecture-analysis)     | Asked it to explain the engine; it found a bug nobody had told it about          | Code0's memory note, session journal   |
| 2   | [Debugging](#2-debugging-the-circuit-that-never-recovers)                   | Fixed that bug; 3 of the new tests fail on the old code                          | Test output before/after, screenshot   |
| 3   | [Database integration](#3-database-integration-paging-that-skipped-results) | Rewrote a query that silently skipped results, after I challenged its plan twice | Code0's plan, test output before/after |
| 4   | [API development](#4-api-development-get-v1event-types)                     | A new validated, indexed endpoint with 6 tests                                   | Commit, Code0's plan, live API output  |
| 5   | [Testing](#5-testing-worker-tests-and-a-5000-event-load-test)               | Worker tests, and a load test: 5,000 events, 0 lost, 0 duplicated                | Commit, Code0's plan, load-test output |

Everything Code0 produced is in the repo. Raw records:

- [`code0-sessions.md`](code0-sessions.md): my journal of every session, with exact prompts and Code0's answers
- [`code0/plans/`](code0/plans/): the plans Code0 wrote and I approved, copied unedited from `~/.code0/plans/`
- [`code0/memory/`](code0/memory/): Code0's own notes about the project, copied unedited from its memory folder
- [`code0/output/`](code0/output/): terminal output from my verification runs
- [`.code0/tasks/`](../.code0/tasks/): the task files Code0 committed with its work

---

## How I worked with Code0

Early on I settled into a loop and kept it for every session:

1. **Plan first.** Code0 reads the code and writes a plan, listing the decisions it wants me to approve.
2. **Argue with the plan.** I check the plan against the code before saying yes. This turned out to be the most valuable step: it's where an untestable test, a broken "Load more" button and a 400 on empty input were all caught, before any code existed.
3. **Build** on a separate branch.
4. **Break it on purpose.** A test that can't fail proves nothing, so every task ends by breaking the new code and checking that the tests catch it.
5. **Verify independently** with my own test, typecheck and lint runs, and in the browser for UI changes.

Code0 picked up on this. Its own memory note from 00:07 on 13 December reads:

> the user reviews test designs closely and wants proof that new tests actually exercise the code path (e.g. temporarily break the code and show the test fails). Plan such checks up front.
>
> from [`code0/memory/2026-12-13.md`](code0/memory/2026-12-13.md)

From then on, its plans included the break-it checks without my asking.

---

## 1. Repository architecture analysis

**What I asked Code0 to do**

Before changing anything, I wanted to understand how one event travels through the system. My prompt was deliberately open:

> understand the architecture

**How it helped**

Code0 traced one event from start to finish, with file and line references for every step:

- **Ingest** (`ingest.ts`): the API stores the event and answers 202; unique indexes make retries safe without transactions.
- **Claim** (`claim.ts`): one atomic `findOneAndUpdate` with a 30-second lease, so two workers can never take the same delivery.
- **Deliver** (`deliver.ts`): circuit check, signing, SSRF check, timeout, then classify the response.
- **Circuit breaker** (`circuit.ts`) and **replay** (`replay.ts`).

Then it went further than I asked and flagged a bug:

> A circuit can get stuck in half_open. checkCircuit only ever moves open → half_open. If the probe's worker dies before recording a result, every later delivery for that endpoint sees half_open and is deferred by 2 s, over and over, and nothing moves the circuit back (packages/core/src/engine/circuit.ts:37).

It saved the finding in its own memory at the same time (23:27, 12 December):

> Possible bug flagged, not yet fixed: circuit can get stuck in `half_open` if probe worker dies (packages/core/src/engine/circuit.ts:37); suggested fix is a half_open timeout.
>
> from [`code0/memory/2026-12-12.md`](code0/memory/2026-12-12.md)

**What I verified myself**

- I opened `circuit.ts` at the line it cited. The only transition out of `open` was `open → half_open`, and nothing ever moved a circuit out of `half_open`. The bug was real.
- I checked its explanation of the claim against `claim.ts`: the filter only matches deliveries that are due or whose lease has expired, so only one racing worker's update can succeed.

**What came out of it**

No code changed in this session. What I got was a map of the engine and a real bug, which became activity 2. It's a good example of Code0 being worth more than the question asked: I asked for an explanation and got a bug report.

Full record: [journal entry 1](code0-sessions.md#1-understand-the-architecture).

---

## 2. Debugging: the circuit that never recovers

**What I asked Code0 to do**

Fix the bug it had found, in a specific way, and prove it with a test:

> When a circuit moves open -> half_open, store a probe deadline (e.g. now + 30s) … In checkCircuit, if the state is half_open and the deadline has passed, let exactly one worker take over the probe with an atomic updateOne … Then add an integration test … Explain any edge cases.

**How it helped**

- **A fix with no schema change.** It reused the existing `circuit.openUntil` field as the probe deadline, so no new field and no data migration were needed. Circuits already stuck would recover on their next check.
- **Four tests**, including 10 workers racing for an expired probe, where exactly one may win.
- **Edge cases I hadn't considered.** A slow probe can't be told apart from a dead one. Code0 explained why a 30-second deadline is safe with a 10-second request timeout, and what happens if someone raises that timeout: at worst, one extra request to a struggling receiver.

**What I verified myself**

I reverted just Code0's change to `circuit.ts` and ran the circuit tests, then restored it ([full output](code0/output/debugging-circuit-tests.txt)):

```
== Before the fix ==
   ✓ opens after repeated failures and then defers without spending attempts
   × sets a probe deadline when moving to half_open
   × sends the next delivery when a half_open probe never reported back
   × lets exactly one worker take over an expired probe
      Tests  3 failed | 3 passed | 20 skipped (26)

== With the fix ==
      Tests  6 passed | 20 skipped (26)
```

I also checked that both takeovers (open → half_open, and taking over an expired probe) use a single `updateOne` filtered on the current state, which is what makes "exactly one worker wins" true.

**What came out of it**

An endpoint whose probe worker crashes now recovers by itself within 30 seconds, instead of staying stuck until someone re-enables it by hand. Commit [`36e0745`](https://github.com/aayusharmaaa/hook-relay/commit/36e0745), which I committed myself rather than through Code0.

![Endpoint with its circuit open and a probe countdown](screenshots/endpoint-detail.png)
_The circuit breaker in the dashboard: open after 14 failures, with the next probe due in 22 seconds._

---

## 3. Database integration: paging that skipped results

**What I asked Code0 to do**

`GET /v1/events?status=dead` only looked at the newest `limit × 5` deliveries, so older matching events could silently drop off later pages. I asked Code0 to fix the MongoDB query so filtering and cursor pagination are correct for any amount of data. I offered two approaches, an aggregation or an indexed scan, and asked it to pick one and explain why.

**How it helped**

- **It chose well, and explained why.** It rejected the aggregation because `$group` has to read every older matching delivery on every page, and could hit MongoDB's 100 MB memory limit. Instead it read deliveries in `eventId` order through two new compound indexes, in small batches, so a page costs the same however deep you go. ([Code0's plan](code0/plans/events-delivery-filter-pagination.md))
- **It took my pushback seriously.** Before approving, I asked about an event with several dead deliveries, and about a full last page. Code0 found that the second was a real bug on _all three_ list endpoints: "Load more" fetched an empty page whenever the total was a multiple of the page size. It widened the fix to the shared `page()` helper.
- **It corrected me, too.** On my second review, I worked out that its batch-boundary test could never reach the boundary code, and suggested testing it by changing `$lt` to `$lte`. Code0 agreed about the gap, but showed my check wouldn't fail in the case I described, only when one event fills a whole batch. It then designed test data where that happens.
- **It admitted a mistake.** After building, it reported that my original 200-event test didn't actually reproduce the bug, and added two tests that do.

**What I verified myself**

- Before approving, I checked the batch arithmetic of the redesigned test. With `limit=1`, a batch of 4 is filled by one event's 5 dead deliveries, so the scan has to continue.
- I reverted Code0's changes to the route and the paging helper and ran the API tests, then restored them ([full output](code0/output/database-pagination-tests.txt)):

```
== Before the fix ==
   × finds old matches when filtering by delivery status
   × finds old matches when status and type are combined
   × keeps paging when each event has many matching deliveries
   × returns each event once when it has several matching deliveries across batch boundaries
   × ends with nextCursor null and no empty trailing page
      Tests  5 failed | 28 passed (33)

== With the fix ==
      Tests  33 passed (33)
```

**What came out of it**

Filtered lists are now correct at any size, every list ends without an empty trailing page, and the two new indexes keep it fast. Commit [`f1ae2aa`](https://github.com/aayusharmaaa/hook-relay/commit/f1ae2aa). I committed this one by hand because Code0's automatic check had failed on a shell mismatch (see [what didn't work so well](#what-didnt-work-so-well)).

This was the session where reviewing the plan mattered most: two rounds of questions turned a one-route fix into a fix for three endpoints, with tests that provably exercise the hard path.

---

## 4. API development: `GET /v1/event-types`

**What I asked Code0 to do**

> Add GET /v1/event-types to the API, returning the project's distinct event types with their 24h count and last-seen time, sorted by count descending … Accept an optional ?q= prefix filter, validated with Zod … Follow the existing patterns … Add Supertest tests for correct counts, scoping to my project, an empty project returning [], and q filtering.

**How it helped**

- **It followed the codebase's conventions**: a Zod schema in `packages/core`, a service, a router scoped to the caller's project, and the standard error shape. ([Code0's plan](code0/plans/event-types-endpoint.md))
- **It added an index** on `{ projectId, createdAt }` for the 24-hour count. The overview page benefits from it too.
- **6 Supertest tests**: counts, isolation between projects, an empty project, prefix filtering, invalid input, missing auth.
- **Checks I hadn't asked for.** It ran MongoDB's `explain()` and showed that listing types reads one index key per _type_, not per event. It also removed its own `.` escaping to prove the prefix test catches the mistake (`payment.` would match `payment_refund.created`).

**What I verified myself**

- The `q` parameter only allows `[a-z0-9_.]`, so escaping `.` is all the regex needs to be safe from injection.
- I called the endpoint on the running app ([full output](code0/output/api-event-types.txt)):

```
$ curl "localhost:3001/v1/event-types?q=pay"
{ "data": [
    { "type": "payment.failed",    "count24h": 21, "lastSeenAt": "2026-12-12T22:51:42.731Z" },
    { "type": "payment.succeeded", "count24h": 20, "lastSeenAt": "2026-12-12T23:01:59.157Z" } ] }

$ curl "localhost:3001/v1/event-types?q=Pay!"
{"error":{"code":"VALIDATION_FAILED", … "field":"q", …}}
```

- The full suite passed on my machine: 115/115.

**What came out of it**

A new endpoint, built in under five minutes, that powers the event-type dropdown on the Events page. I also built that dropdown with Code0: an accessible combobox whose keyboard logic sits in a reducer covered by 17 tests ([plan](code0/plans/event-type-combobox.md), [journal entry 5](code0-sessions.md#5-event-type-combobox-on-the-events-page)).

![Commit f204e8c, co-authored by Code-Zero](code0/screenshots/commit-api.png)
_One of the three commits from this session on GitHub, co-authored by Code-Zero._

![Events page with the event-type dropdown](screenshots/events-filter.png)
_The endpoint in use: the Events page dropdown lists each type with its 24-hour count._

---

## 5. Testing: worker tests and a 5,000-event load test

**What I asked Code0 to do**

The worker loop had no tests of its own, and nothing proved the README's main claim, "nothing lost, nothing duplicated", at volume. I asked for:

- **Worker integration tests:** pickup, graceful `stop()`, two workers sharing one queue, a crashed worker's lease being reclaimed.
- **A load test:** 5,000 events through 2 workers, counting receiver hits per `webhook-id`.
- **Proof:** break `stop()` twice on purpose to show the tests can fail.

**How it helped**

- **It spotted a test that would have proved nothing.** At the default 500 ms idle sleep, a broken `stop()` would still finish under a second. So the idle test uses a 10-second sleep, and it only passes if `stop()` really wakes sleeping workers. ([Code0's plan](code0/plans/worker-tests-and-loadtest.md))
- **It measured the right thing.** It started workers before ingesting, so latency reflects what a real producer sees, and gave the load test its own throwaway database.
- **It reported a finding I hadn't asked for.** Delivery runs at only 68–80 per second, while ingest runs at about 210, so a backlog builds. It listed suspects without claiming to know the cause, and saved the baseline to its memory ([`2026-12-13.md`](code0/memory/2026-12-13.md), 03:58).

**What I verified myself**

- **Its break-on-purpose runs:** not waking idle workers made `stop()` take 9.9 seconds, failing the idle test. Not waiting for in-flight work failed the in-flight test.
- **Typecheck and ESLint,** which Code0 couldn't run itself: both clean. The full suite: 137/137 at the time.
- **I ran the load test again myself**, a third run ([full output](code0/output/testing-loadtest.txt)):

```
Events          5,000
Missing         0
Duplicates      0
Not succeeded   0
By worker       load-a: 2,495, load-b: 2,505
Throughput      62.8 deliveries/s

PASS: 5,000 events delivered exactly once (missing 0, duplicates 0)
```

**What came out of it**

`npm run loadtest` now proves the core guarantee: three runs, 15,000 events, none lost, none duplicated. The throughput finding is documented as a known limitation in the README rather than hidden. Commits [`05276b6`](https://github.com/aayusharmaaa/hook-relay/commit/05276b6), [`bfd2aea`](https://github.com/aayusharmaaa/hook-relay/commit/bfd2aea).

![Commit 05276b6, co-authored by Code-Zero](code0/screenshots/commit-testing.png)
_The worker tests on GitHub, co-authored by Code-Zero._

> **About refactoring:** I planned a refactor (pulling the "what happens next" decision in `deliver.ts` into a pure function) but chose to spend the session on the load test instead, since it proves a more important claim. The refactoring Code0 did do was in activity 3: it moved the `limit + 1` paging logic into the shared `page()` helper, so all three list endpoints behave the same.

---

## What I learned about working with Code0

### What worked well

- **It finds real problems.** In activity 1 it found a bug unprompted, and in activity 5 a performance issue. Both are documented, not hidden.
- **Plans are where the value is.** Arguing with a plan costs minutes; arguing with finished code costs hours. Every significant correction happened at plan stage.
- **It pushes back.** When my suggested test was wrong, it said so and explained why.
- **It's honest about its gaps.** It reported when its own test didn't reproduce the bug, and when it couldn't run typecheck or lint.

### What didn't work so well

- **Shell mismatch.** In the pagination session, Code0's automatic check ran a PowerShell command in Command Prompt and failed for reasons that had nothing to do with the code, so it didn't commit. Telling it to write commands in Command Prompt syntax fixed this for every later session, and it saved that rule to its memory.
- **It can be confidently wrong.** Its first pagination test didn't test the bug at all. Only the break-it-on-purpose step exposed that, which is why I never skipped it.
- **Branch housekeeping.** Code0 creates a branch per plan and switches branches automatically. Once, it committed unrelated work-in-progress from my working folder onto its branch, with its co-author line; I had to reset that branch and move the work to its own commit.

### Demonstration

Screenshots of the finished app, all taken from the running Docker stack, are in [section 7 of the README](../README.md#7-screenshots-and-demonstration).
