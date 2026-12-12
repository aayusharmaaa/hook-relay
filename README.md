# HookRelay

**Reliable webhook delivery, with a flight recorder for every attempt.**

Apps send an event to HookRelay once. HookRelay delivers it to every subscribed endpoint, signs each request, retries failures with exponential backoff, parks the ones that keep failing in a dead-letter queue, and records every attempt so you can see exactly what happened and replay it.

Built with the MERN stack (MongoDB, Express, React, Node.js) in TypeScript.

![Overview](docs/screenshots/overview.png)

> Screenshots in this README were rendered with sample data. Replace them with your own after running the demo below.

## The problem

When an app sends a webhook and the receiver is down, slow or returns a 500, the event is usually lost. Nobody notices until a customer says their payment never showed up. Retrying naively causes its own problems: duplicate processing, retry storms against a recovering server, and one broken receiver slowing everyone else down.

## Features

| Area                        | What it does                                                                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Idempotent ingest**       | `POST /v1/events` with an `Idempotency-Key`. Repeating the request returns the original event; reusing a key with a different body is rejected (409).                                         |
| **Fan-out**                 | Each event goes to every endpoint subscribed to its type: exact (`payment.succeeded`), prefix (`payment.*`) or all (`*`).                                                                     |
| **Safe concurrent workers** | Any number of worker processes share one queue. Atomic claiming with leases means no delivery is sent by two workers at once, and a crashed worker's job is picked up when its lease expires. |
| **Retries**                 | Exponential backoff with full jitter. `Retry-After` honoured on 429 and 503. 5xx, 408, 429, timeouts and connection errors retry; other 4xx fail immediately.                                 |
| **Dead-letter queue**       | Deliveries that run out of retries are kept, grouped by endpoint and error, and can be replayed one at a time or in bulk.                                                                     |
| **Circuit breaker**         | After 5 consecutive failures an endpoint's circuit opens. Deliveries wait without using up retries, then one probe decides whether to resume.                                                 |
| **Signatures**              | HMAC-SHA256 following the [Standard Webhooks](https://www.standardwebhooks.com/) spec (verified against its reference test vector). Secret rotation with a 24-hour overlap.                   |
| **SSRF protection**         | Endpoint URLs pointing at private, loopback, link-local or cloud-metadata addresses are refused, at creation and again before every send. Redirects are never followed.                       |
| **410 Gone**                | A receiver answering 410 has its endpoint disabled automatically.                                                                                                                             |
| **Delivery timeline**       | Every attempt stored with status, latency, headers, response body (first 2 KB) and which worker sent it. Kept 30 days (TTL index).                                                            |
| **Chaos Receiver**          | A demo receiver you can switch to 500, timeout, slow, flaky, 429 or 410 at runtime. It verifies signatures and ignores duplicate `webhook-id`s, as a real receiver should.                    |
| **Dashboard**               | Overview, endpoints, event explorer, delivery timeline, dead letters, chaos controls and API keys. Live-updating.                                                                             |

## Architecture

```
  Producer app ──POST /v1/events──▶  API (Express)  ──writes──▶  MongoDB  ◀──claims──  Workers × N  ──signed POST──▶  Receiver
                                         ▲                    events                   │
  Dashboard (React) ──────reads──────────┘                    deliveries (queue)       └─ retry · DLQ · circuit breaker
                                                              attempts (TTL 30 d)
                                                              endpoints, users, keys
```

The API only writes to MongoDB and returns `202 Accepted`. Workers do all the slow, failure-prone network calls, so a dead receiver never slows ingest. MongoDB is both the record and the work queue.

| Folder          | Responsibility                                                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Shared logic: Mongoose models, Zod schemas, signing, backoff, SSRF guard, and the delivery engine (ingest, claim, deliver, circuit breaker, replay) |
| `apps/api`      | Express REST API: auth (JWT and API keys), validation, endpoints, events, deliveries, stats                                                         |
| `apps/worker`   | The worker loop: claims due deliveries and runs them through the engine. Graceful shutdown                                                          |
| `apps/receiver` | Chaos Receiver                                                                                                                                      |
| `apps/web`      | React dashboard (Vite, Tailwind, TanStack Query, Recharts, Motion)                                                                                  |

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

## Getting started

### With Docker (recommended)

Requires Docker Desktop.

```bash
git clone https://github.com/aayusharmaaa/hook-relay.git
cd hook-relay
docker compose up --build
```

| Service        | URL                       |
| -------------- | ------------------------- |
| Dashboard      | http://localhost:5173     |
| API            | http://localhost:3001     |
| Chaos Receiver | http://localhost:4000     |
| MongoDB        | mongodb://localhost:27017 |

Compose runs **two worker containers** against the same queue.

Optional demo data (creates `demo@hookrelay.dev` / `demo-password`, an API key, the demo endpoint and 30 events):

```bash
npm install && npm run seed
```

### Without Docker

Requires Node 22 and a MongoDB 7 on `localhost:27017`.

```bash
npm install
cp .env.example .env
npm run dev          # API, worker, receiver and dashboard together
```

When running outside Docker, the demo endpoint URL is `http://localhost:4000/hooks/demo`. `.env.example` already trusts `localhost` for the SSRF guard.

## Demo script (about 5 minutes)

1. Open http://localhost:5173 and create an account.
2. **Chaos receiver → Connect.** This creates an endpoint for the receiver and gives it the signing secret.
3. **Fire 20.** Events flow; the overview chart moves.
4. Switch the receiver to **500**. Open any new event: attempts fail and the next-attempt countdown ticks. After 5 failures the endpoint's circuit opens.
5. Switch back to **Healthy**. One probe goes through, the circuit closes and the backlog drains. The timeline shows success on a later attempt.
6. `docker compose stop worker` partway through a burst, then `docker compose start worker`. In-flight deliveries are picked up after their 30-second lease expires.
7. **Dead letters → Replay all.** Then replay a succeeded event and watch the Chaos Receiver log flag it as a duplicate and skip it.

## API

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

## Testing

```bash
npm run test:unit          # no database needed
npm test                   # unit + integration
```

Integration tests use `MONGO_URL` if set, otherwise they start an in-memory MongoDB (`mongodb-memory-server`). GitHub Actions runs lint, typecheck, all tests against a real MongoDB 7, and the dashboard build on every push.

What's covered:

- **Unit:** backoff bounds and jitter, `Retry-After` parsing, signing (including the Standard Webhooks reference vector, tampered bodies, stale timestamps, rotation), SSRF ranges including IPv4-mapped IPv6, status classification, event-type matching.
- **Engine (integration):** idempotent ingest and repair of an interrupted fan-out; 10 workers racing for one delivery (exactly one wins); lease-expiry recovery; a stale worker unable to overwrite the new owner; signed delivery verified end to end; retry → dead letter; recovery on a later attempt; 400 not retried; `Retry-After`; timeouts; 410 disabling the endpoint; SSRF at send time; paused endpoints; circuit opening and the half-open probe; replay keeping history.
- **API (integration):** auth and validation errors, tenant isolation, SSRF on endpoint create, secret rotation, idempotency replay and conflict, malformed JSON, API key revocation and scope, event detail, stats, bulk replay.

## Known limitations

- **DNS rebinding:** the SSRF check resolves the hostname, then `fetch` resolves it again. A hostile DNS server could answer differently the second time. The fix is to connect to the already-checked IP; not done yet.
- **Polling:** workers poll MongoDB when idle (every 500 ms) and the dashboard polls the API. Fine at this scale; push-based queues and Server-Sent Events would scale further.
- **No ordering guarantee:** retries reorder events. Receivers should rely on event timestamps or fetch the latest state.
- **One project per user**, no teams or roles.
- **No per-tenant fairness:** one tenant with a huge backlog delays others' deliveries.
- Attempt response bodies are truncated at 2 KB.

## How AI tools were used

This project was built with AI assistance. The initial scaffolding and much of the implementation were generated with an AI coding assistant, then reviewed, tested and extended.

<!-- Add your Code0 summary here. Keep it to things you actually did. -->

### Code0

The assignment requires the Code0 VS Code extension. The activities I used it for, with what I checked myself, are logged in [docs/code0-log.md](docs/code0-log.md).

| #   | Activity | What Code0 helped with | What I verified |
| --- | -------- | ---------------------- | --------------- |
| 1   |          |                        |                 |
| 2   |          |                        |                 |
| 3   |          |                        |                 |

## Tech stack

MongoDB 7 + Mongoose · Express 5 · React 19 · Node.js 22 · TypeScript · Zod · TanStack Query · Tailwind CSS 4 · Motion · Recharts · Vitest + Supertest · Docker Compose · GitHub Actions
