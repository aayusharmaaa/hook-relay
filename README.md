# HookRelay

**Webhooks that arrive. Even when receivers don't.**

[![CI](https://github.com/aayusharmaaa/hook-relay/actions/workflows/ci.yml/badge.svg)](https://github.com/aayusharmaaa/hook-relay/actions/workflows/ci.yml)
![MERN](https://img.shields.io/badge/stack-MongoDB%20·%20Express%20·%20React%20·%20Node-22d3ee)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Tests](https://img.shields.io/badge/tests-148%20passing-3fb950)

HookRelay is a webhook delivery service. Your app sends an event once; HookRelay signs it, delivers it to every subscribed endpoint, retries what fails, parks what keeps failing in a dead-letter queue, and records every attempt so you can see exactly what happened and replay it.

![HookRelay landing page](docs/screenshots/landing.png)

| Assignment requirement                  | Section                                                           |
| --------------------------------------- | ----------------------------------------------------------------- |
| 1. Project name and description         | [Project name and description](#1-project-name-and-description)   |
| 2. Features and functionality           | [Features and functionality](#2-features-and-functionality)       |
| 3. Technologies used                    | [Technologies used](#3-technologies-used)                         |
| 4. Application architecture             | [Application architecture](#4-application-architecture)           |
| 5. Setup and installation               | [Setup and installation](#5-setup-and-installation)               |
| 6. Running the application              | [Running the application](#6-running-the-application)             |
| 7. Screenshots or a short demonstration | [Screenshots and demonstration](#7-screenshots-and-demonstration) |
| 8. AI development experience            | [How I used Code0](#8-ai-development-experience-how-i-used-code0) |
| 9. 3–5 specific Code0 tasks             | [Five tasks done with Code0](#9-five-tasks-done-with-code0)       |

---

## 1. Project name and description

**HookRelay**: reliable webhook delivery, with a flight recorder for every attempt.

### The problem

When an app sends a webhook and the receiver is down, slow or returns a 500, the event is usually lost. Nobody notices until a customer says their payment never showed up. Retrying naively causes its own problems: duplicate processing, retry storms against a recovering server, and one broken receiver tying up everyone else's deliveries.

### What HookRelay does about it

- **Never loses an event.** The API stores the event before answering, and workers keep retrying with backoff until it's delivered or deliberately parked as a dead letter.
- **Never lets one bad receiver hurt the rest.** A circuit breaker stops hammering a failing endpoint without burning its retries.
- **Shows its work.** Every attempt is recorded (status, latency, headers, response, worker) and any delivery can be replayed.
- **Is safe to run at scale.** Any number of workers share one queue, and an atomic claim with a lease means no delivery is ever sent by two workers at once.

A 5,000-event load test through two competing workers delivered every event exactly once: **0 missing, 0 duplicated** ([results](#load-test)).

---

## 2. Features and functionality

| Area                         | What it does                                                                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Idempotent ingest**        | `POST /v1/events` with an `Idempotency-Key`. Repeating the request returns the original event; reusing a key with a different body is rejected (409).                                         |
| **Fan-out**                  | Each event goes to every endpoint subscribed to its type: exact (`payment.succeeded`), prefix (`payment.*`) or all (`*`).                                                                     |
| **Safe concurrent workers**  | Any number of worker processes share one queue. Atomic claiming with leases means no delivery is sent by two workers at once, and a crashed worker's job is picked up when its lease expires. |
| **Retries**                  | Exponential backoff with full jitter, 8 attempts. `Retry-After` honoured on 429 and 503. 5xx, 408, 429, timeouts and connection errors retry; other 4xx fail immediately.                     |
| **Dead-letter queue**        | Deliveries that run out of retries are kept, grouped by endpoint and error, and can be replayed one at a time or in bulk.                                                                     |
| **Circuit breaker**          | After 5 consecutive failures an endpoint's circuit opens. Deliveries wait without using up retries, then one probe decides whether to resume.                                                 |
| **Signatures**               | HMAC-SHA256 following the [Standard Webhooks](https://www.standardwebhooks.com/) spec (verified against its reference test vector). Secret rotation with a 24-hour overlap.                   |
| **SSRF protection**          | Endpoint URLs pointing at private, loopback, link-local or cloud-metadata addresses are refused, at creation and again before every send. Redirects are never followed.                       |
| **410 Gone**                 | A receiver answering 410 has its endpoint disabled automatically.                                                                                                                             |
| **Delivery timeline**        | Every attempt stored with status, latency, headers, response body (first 2 KB) and which worker sent it. Kept 30 days (TTL index).                                                            |
| **Event types**              | `GET /v1/event-types` lists the project's event types with 24-hour counts; the Events page filters with a keyboard-accessible dropdown built on it.                                           |
| **Chaos Receiver**           | A demo receiver you can switch to 500, timeout, slow, flaky, 429 or 410 at runtime. It verifies signatures and ignores duplicate `webhook-id`s, as a real receiver should.                    |
| **Live dashboard**           | Overview with charts, endpoints and their circuits, an event explorer, per-delivery timelines, dead letters, chaos controls and API keys. Updates every few seconds.                          |
| **Landing page + simulator** | A public landing page with an in-browser delivery simulator: break the receiver and watch retries, the circuit breaker and the dead-letter queue, using the engine's real settings.           |
| **Accounts and API keys**    | Dashboard sign-in with JWT; API keys for producers, shown once and stored only as a SHA-256 hash. Every query is scoped to the caller's project.                                              |

### User workflows

1. **Send events.** Create an API key and an endpoint, then `POST /v1/events`. HookRelay answers `202` at once and delivers in the background.
2. **Debug a failure.** Open an event to see each attempt on a timeline: status code, latency, headers and response body, and when the next retry is due.
3. **Recover from an outage.** When a receiver goes down, its circuit opens and deliveries wait. When it's back, one probe closes the circuit and the backlog drains. Anything that ran out of retries is in Dead letters, ready to replay.

---

## 3. Technologies used

| Layer         | Technology                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------- |
| Database      | **MongoDB 7** with Mongoose: records, work queue, TTL index for attempt history              |
| Backend       | **Node.js 22**, **Express 5**, Zod validation, JWT auth, pino logging                        |
| Frontend      | **React 19**, Vite, TanStack Query, Tailwind CSS 4, Motion, Recharts                         |
| Language      | TypeScript (strict) across every package, in an npm workspaces monorepo                      |
| Testing       | Vitest, Supertest, real MongoDB in CI, plus a load-test script                               |
| Tooling       | Docker Compose, GitHub Actions (lint, typecheck, tests, build), ESLint, Prettier             |
| AI assistance | **Code0 VS Code extension** (see [section 8](#8-ai-development-experience-how-i-used-code0)) |

---

## 4. Application architecture

```
  Producer app ──POST /v1/events──▶  API (Express)  ──writes──▶  MongoDB  ◀──claims──  Workers × N  ──signed POST──▶  Receiver
                                         ▲                    events                   │
  Dashboard (React) ──────reads──────────┘                    deliveries (queue)       └─ retry · DLQ · circuit breaker
                                                              attempts (TTL 30 d)
                                                              endpoints, users, keys
```

The API only writes to MongoDB and returns `202 Accepted`. Workers do every slow, failure-prone network call, so a dead receiver never slows ingest. MongoDB is both the record and the work queue.

| Folder          | Responsibility                                                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Shared logic: Mongoose models, Zod schemas, signing, backoff, SSRF guard, and the delivery engine (ingest, claim, deliver, circuit breaker, replay) |
| `apps/api`      | Express REST API: auth (JWT and API keys), validation, endpoints, events, deliveries, event types, stats                                            |
| `apps/worker`   | The worker loop: claims due deliveries and runs them through the engine, with graceful shutdown                                                     |
| `apps/receiver` | Chaos Receiver                                                                                                                                      |
| `apps/web`      | React landing page and dashboard                                                                                                                    |
| `scripts`       | Demo seeding and the load test                                                                                                                      |

### Delivery lifecycle

```
pending ──claim──▶ in_flight ──2xx─────────────────────────▶ succeeded
                       │
                       ├─ 5xx / 408 / 429 / timeout ─▶ retrying ──(nextAttemptAt)──▶ in_flight
                       │                                  │
                       │                         attempts exhausted
                       │                                  ▼
                       ├─ other 4xx, SSRF block ─────────▶ dead ──replay──▶ pending
                       │
                       └─ lease expired (worker crashed) ─▶ claimable again
```

### Key design decisions

**At-least-once delivery, not exactly-once.** If a request times out, the sender can't know whether the receiver processed it, so exactly-once _delivery_ is impossible over a network. HookRelay guarantees at-least-once and sends the same `webhook-id` on every retry; receivers get exactly-once _processing_ by ignoring IDs they've already handled. The Chaos Receiver shows this.

**The claim query.** Workers take work with one atomic `findOneAndUpdate` (`packages/core/src/engine/claim.ts`). MongoDB updates a single document atomically, so when two workers race for the same delivery only one matches the filter. Every later write by the worker filters on `leaseOwner`, so a worker whose lease expired can never overwrite the result of the worker that took over.

**No transactions for ingest.** Two unique indexes, `(projectId, idempotencyKey)` on events and `(eventId, endpointId)` on deliveries, make ingest safe to repeat. If the API crashes between writing the event and its deliveries, the client's retry finds the event and fills in only the missing deliveries. This works without a replica set.

**MongoDB as the queue.** The assignment calls for MERN, and an atomic claim with leases is correct at this scale. The cost is polling. At higher volume I'd move the queue to Redis Streams, SQS or Kafka and keep MongoDB for history.

**The circuit breaker doesn't burn retries.** While an endpoint's circuit is open its deliveries are postponed, not attempted, so a 10-minute outage doesn't push everything into dead letters.

---

## 5. Setup and installation

### Prerequisites

- **Docker Desktop** (recommended), or
- **Node.js 22** and **MongoDB 7** on `localhost:27017` to run without Docker

### With Docker (recommended)

```bash
git clone https://github.com/aayusharmaaa/hook-relay.git
cd hook-relay
docker compose up --build
```

That's all: MongoDB, the API, **two worker containers** sharing one queue, the Chaos Receiver and the dashboard all start together.

### Without Docker

```bash
git clone https://github.com/aayusharmaaa/hook-relay.git
cd hook-relay
npm install
cp .env.example .env
npm run dev          # API, worker, receiver and dashboard together
```

| Variable                | Default in `.env.example`             | Purpose                                                        |
| ----------------------- | ------------------------------------- | -------------------------------------------------------------- |
| `MONGO_URL`             | `mongodb://localhost:27017/hookrelay` | Database                                                       |
| `JWT_SECRET`            | `change-me-to-a-long-random-string`   | Signs dashboard sessions. Change it outside local development  |
| `CORS_ORIGINS`          | `http://localhost:5173`               | Origins allowed to call the API                                |
| `ALLOWED_PRIVATE_HOSTS` | `localhost,127.0.0.1`                 | Hosts the SSRF guard trusts, so the local Chaos Receiver works |
| `ALLOW_HTTP_ENDPOINTS`  | `false`                               | Allow plain-HTTP endpoint URLs                                 |

Outside Docker, the demo endpoint URL is `http://localhost:4000/hooks/demo`.

---

## 6. Running the application

| Service        | URL                                      |
| -------------- | ---------------------------------------- |
| Landing page   | http://localhost:5173                    |
| Dashboard      | http://localhost:5173 (after signing in) |
| API            | http://localhost:3001                    |
| Chaos Receiver | http://localhost:4000                    |
| MongoDB        | mongodb://localhost:27017                |

**Optional demo data.** This creates `demo@hookrelay.dev` / `demo-password`, an API key, the demo endpoint and 30 events:

```bash
npm install && npm run seed
```

### Demo script (about 5 minutes)

1. Open http://localhost:5173. Try the **simulator** on the landing page, then **Create an account** (or sign in with the demo account).
2. **Chaos receiver → Connect.** This creates an endpoint for the receiver and gives it the signing secret.
3. **Fire 20.** Events flow and the overview chart moves.
4. Switch the receiver to **500**. Open any new event: attempts fail and the next-attempt countdown ticks. After 5 failures the endpoint's circuit opens.
5. Switch back to **Healthy**. One probe goes through, the circuit closes and the backlog drains. The timeline shows success on a later attempt.
6. Run `docker compose stop worker` partway through a burst, then `docker compose start worker`. In-flight deliveries are picked up after their 30-second lease expires.
7. **Dead letters → Replay all.** Then replay a succeeded event and watch the Chaos Receiver log flag it as a duplicate and skip it.

### Useful commands

```bash
npm run dev              # everything, without Docker
npm run test:unit        # unit tests, no database needed
npm test                 # unit + integration
npm run loadtest         # 5,000 events through 2 workers (needs MONGO_URL)
npm run typecheck        # every package
npm run lint
```

---

## 7. Screenshots and demonstration

<!-- Demo video: add a link here if you record one. -->

|                                                                                                                                                    |                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Landing page](docs/screenshots/landing.png) **Landing page.** What HookRelay is, in one screen.                                                  | ![Delivery simulator](docs/screenshots/simulator.png) **Simulator.** The receiver set to 500: retries back off and the circuit opens.       |
| ![Overview](docs/screenshots/overview.png) **Overview.** Live success rate, latency, dead letters and attempts per minute.                         | ![Event timeline](docs/screenshots/event-detail.png) **Event timeline.** Failed attempts, then success, with headers and response for each. |
| ![Events with type filter](docs/screenshots/events-filter.png) **Events.** Filter by delivery status or pick an event type with its 24-hour count. | ![Endpoint detail](docs/screenshots/endpoint-detail.png) **Endpoint.** Its circuit state, success rate and signing secret.                  |
| ![Dead letters](docs/screenshots/dlq.png) **Dead letters.** Grouped by endpoint and error, replayable in bulk.                                     | ![Chaos receiver](docs/screenshots/chaos.png) **Chaos receiver.** Switch the demo receiver to failing modes at runtime.                     |

---

## 8. AI development experience: how I used Code0

I built HookRelay with AI assistance and kept a record of who did what:

- **An AI coding assistant** produced the initial scaffold and much of the first implementation, and later the landing page and delivery simulator. I reviewed, ran and tested that code.
- **Code0** did every engineering change after the scaffold, covering each capability the assignment lists: application understanding, debugging, database integration, API creation, component development and testing.

### How I worked with Code0

Every Code0 task followed the same loop:

1. **Ask for a plan first.** Code0 reads the code and proposes an approach, with the decisions it wants approved.
2. **Review the plan against the code before approving.** This is where most problems surfaced: I worked out that one planned test could never reach the code it was meant to test, and that an empty search box would get a 400 from the API.
3. **Let it build**, on its own branch.
4. **Break the code on purpose.** Each task ends by breaking the new code a few ways and checking that the tests fail. A test that can't fail proves nothing.
5. **Verify independently.** I re-ran the tests, typecheck and lint myself, and checked UI changes in the browser.

### What worked and what didn't

- **It finds real bugs.** Asked only to explain the architecture, Code0 found a circuit breaker that could stay stuck forever. That became the first fix.
- **It pushes back, and is sometimes right.** When I suggested a way to test the pagination fix, Code0 showed my check wouldn't fail in the case I meant, and redesigned the test.
- **It isn't always right either.** Its first pagination test didn't reproduce the bug at all. Breaking the code on purpose is what exposed that.
- **Shell friction.** Code0's automatic checks ran PowerShell syntax in Command Prompt, so early verifications failed for reasons that had nothing to do with the code. Asking for Command Prompt syntax fixed it.
- **It reports what it didn't do.** It said when it couldn't run typecheck or ESLint, and it flagged that delivery throughput was lower than expected. That finding is now in [Known limitations](#known-limitations).

---

## 9. Five tasks done with Code0

Full write-ups are in [docs/code0-log.md](docs/code0-log.md). The complete session journal, with exact prompts, Code0's plans and my review questions, is in [docs/code0-sessions.md](docs/code0-sessions.md).

| #   | Task                                      | What Code0 did                                                                                                          | What I verified                                                                                                    |
| --- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1   | **Application understanding + debugging** | Walked through the engine and found that a circuit could stay stuck in `half_open`; then fixed it with a probe deadline | 3 of its new tests fail on the old code; 10 workers racing for an expired probe, exactly one wins                  |
| 2   | **Database integration**                  | Rewrote filtered event paging as an indexed, batched scan that stays correct for any amount of data                     | Two review rounds before approving; it found an empty-last-page bug on all three lists; broke the code 3 ways      |
| 3   | **API creation**                          | Built `GET /v1/event-types` with Zod validation, a new index and 6 Supertest tests                                      | Its `explain()` query plan; the `q` whitelist that makes the regex safe; 115/115 tests                             |
| 4   | **Component development**                 | Built the accessible event-type combobox, with its keyboard logic in a reducer covered by 17 unit tests                 | Two plan gaps I raised; broke the reducer two ways; checked keyboard, free text and the error state in the browser |
| 5   | **Testing**                               | Wrote worker tests and a 5,000-event load test                                                                          | Broke `stop()` two ways; 0 events lost, 0 duplicated; ran the typecheck and lint it couldn't                       |

<!-- Code0 screenshots: add one per task, e.g. ![Code0 reviewing the pagination plan](docs/screenshots/code0-2.png) -->

---

## Testing and quality

**148 tests** run in CI on every push, against a real MongoDB 7, alongside lint, typecheck and the dashboard build.

- **Unit:** backoff bounds and jitter, `Retry-After` parsing, signing (including the Standard Webhooks reference vector, tampered bodies, stale timestamps, rotation), SSRF ranges including IPv4-mapped IPv6, status classification, event-type matching.
- **Engine (integration):** idempotent ingest and repair of an interrupted fan-out; 10 workers racing for one delivery (exactly one wins); lease-expiry recovery; a stale worker unable to overwrite the new owner; signed delivery verified end to end; retry → dead letter; recovery on a later attempt; 400 not retried; `Retry-After`; timeouts; 410 disabling the endpoint; SSRF at send time; paused endpoints; circuit opening, the half-open probe and probe takeover; replay keeping history.
- **Worker (integration):** a queued delivery is picked up; `stop()` waits for in-flight work and wakes sleeping slots at once; two workers never send the same delivery; a crashed worker's expired lease is reclaimed.
- **API (integration):** auth and validation errors, tenant isolation, SSRF on endpoint create, secret rotation, idempotency replay and conflict, malformed JSON, API key revocation and scope, event detail, filtered pagination, event types, stats, bulk replay.
- **Dashboard (unit):** the combobox's keyboard logic, and the simulator's retry, circuit and replay rules.

Integration tests use `MONGO_URL` if set, otherwise they start an in-memory MongoDB.

### Load test

`npm run loadtest` sends 5,000 events through 2 in-process workers (10 slots each) into a fast local receiver, using a throwaway database, and fails if any event is missing or arrives twice. Two runs on a laptop with MongoDB in Docker:

|                                      | Run 1         | Run 2         |
| ------------------------------------ | ------------- | ------------- |
| Missing / duplicated / not delivered | 0 / 0 / 0     | 0 / 0 / 0     |
| Split between workers                | 2,475 / 2,525 | 2,493 / 2,507 |
| Total time                           | 73.8 s        | 62.4 s        |
| Deliveries per second                | 67.7          | 80.2          |

Correctness held. Throughput is the weak point (see below).

---

## API reference

All routes are under `/v1`. Authenticate with `Authorization: Bearer <token>`: either a dashboard session (JWT) or an API key (`hr_live_…`).

| Method             | Path                                               | Notes                                                                                        |
| ------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| POST               | `/auth/register`, `/auth/login`                    | Returns a JWT                                                                                |
| GET                | `/auth/me`                                         |                                                                                              |
| GET, POST          | `/api-keys`                                        | Session only. The key is shown once; only its SHA-256 hash is stored                         |
| DELETE             | `/api-keys/:id`                                    | Revoke                                                                                       |
| GET, POST          | `/endpoints`                                       | SSRF check on create. Response includes the signing secret                                   |
| GET, PATCH, DELETE | `/endpoints/:id`                                   | `status: active` re-enables a disabled endpoint and resets its circuit                       |
| GET                | `/endpoints/:id/secret`                            |                                                                                              |
| POST               | `/endpoints/:id/rotate-secret`                     | Old secret keeps signing for 24 hours                                                        |
| POST               | `/endpoints/:id/test`                              | Sends a `hookrelay.test` event to this endpoint only                                         |
| POST               | `/events`                                          | `Idempotency-Key` header required. 202 when new, 200 + `Idempotent-Replayed: true` on repeat |
| GET                | `/events?type=&status=&endpointId=&cursor=&limit=` | Cursor pagination                                                                            |
| GET                | `/events/:id`                                      | With deliveries and attempts                                                                 |
| GET                | `/event-types?q=`                                  | Distinct types with 24-hour counts and last-seen time; optional prefix filter                |
| GET                | `/deliveries?status=&endpointId=&cursor=&limit=`   |                                                                                              |
| POST               | `/deliveries/:id/replay`                           | Finished deliveries only (409 otherwise)                                                     |
| POST               | `/dlq/replay`                                      | `{ "deliveryIds": [...] }` or `{ "all": true, "endpointId"?: "..." }`                        |
| GET                | `/stats/overview`                                  |                                                                                              |
| GET                | `/healthz`                                         | Not under `/v1`                                                                              |

Every error has the same shape:

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Request is invalid", "details": [{ "field": "type", "message": "..." }] } }
```

Send an event:

```bash
curl -X POST http://localhost:3001/v1/events \
  -H "Authorization: Bearer $HOOKRELAY_KEY" \
  -H "Idempotency-Key: order-1042-paid" \
  -H "Content-Type: application/json" \
  -d '{"type":"payment.succeeded","payload":{"orderId":"ord_1042","amount":4200}}'
```

Verify a webhook in your receiver (Node):

```ts
import { verify } from '@hookrelay/core'; // or any Standard Webhooks library

const result = verify(
  secret,
  {
    id: req.headers['webhook-id'],
    timestamp: req.headers['webhook-timestamp'],
    signature: req.headers['webhook-signature'],
  },
  rawBody,
); // the raw request body, not re-serialised JSON
```

---

## Known limitations

- **Delivery throughput:** the load test delivers 68–80 per second while ingest runs at about 210, so a burst builds a backlog and most of the latency is queue time. Likely causes, not yet profiled: about six database round trips per delivery, a circuit-reset write on every success, and all workers competing for the same oldest rows.
- **DNS rebinding:** the SSRF check resolves the hostname, then `fetch` resolves it again. A hostile DNS server could answer differently the second time. The fix is to connect to the already-checked IP; not done yet.
- **Polling:** workers poll MongoDB when idle (every 500 ms) and the dashboard polls the API. Fine at this scale; push-based queues and Server-Sent Events would scale further.
- **No ordering guarantee:** retries reorder events. Receivers should rely on event timestamps or fetch the latest state.
- **One project per user**, no teams or roles, and no per-tenant fairness: one tenant with a huge backlog delays others' deliveries.
- Attempt response bodies are truncated at 2 KB.
