# Add GET /v1/event-types

## Context

The dashboard and API clients have no way to list which event types a project sends. The new endpoint returns
each distinct type in the caller's project, with how many events of that type arrived in the last 24 hours
and when it was last seen. It's sorted by that count, highest first, and an optional `?q=` keeps only types
starting with a given prefix.

```json
{ "data": [{ "type": "payment.succeeded", "count24h": 42, "lastSeenAt": "2026-12-13T10:00:00.000Z" }] }
```

## Approach

**How I read the request.** "The project's distinct event types" means every type the project has ever sent,
not only those seen in the last 24 hours. So a type that stopped arriving is still listed, with
`count24h: 0`, and its `lastSeenAt` shows when it stopped. Events are never deleted (no TTL), so this list
covers all of history.

**Order.** `count24h` descending, as asked. Ties are broken by `lastSeenAt` descending, then `type`
ascending, so the order is stable and the tests are deterministic.

1. **`packages/core/src/schemas.ts`.** Add `listEventTypesQuerySchema`:
   - `z.object({ q: z.string().trim().min(1).max(100).regex(/^[a-z0-9_.]+$/, '…').optional() })`.
   - These are the same characters `EVENT_TYPE_PATTERN` allows, so any prefix of a real type is valid.
   - Anything else, such as `?q=Pay*`, gets the standard 400 `VALIDATION_FAILED` with `field: "q"`, through
     the existing `parse()`.

2. **`packages/core/src/models/event.ts`.** Add the index `{ projectId: 1, createdAt: -1 }`.
   - The 24-hour count filters on `createdAt`, and today no index starts with `projectId, createdAt`, so the
     count would scan every event in the project.
   - The `events24h` count on the existing overview endpoint (`services/stats.ts:60`) runs the same filter
     and benefits too.

3. **`apps/api/src/services/eventTypes.ts`** (new, next to `stats.ts`). `listEventTypes(projectId, q?, now)`
   runs two aggregations in parallel on `Event`, then merges them in code:
   - **Every type plus last seen:**
     - `$match { projectId, type: /^<q>/ }`
     - `$sort { type: 1, _id: -1 }`
     - `$group { _id: '$type', lastSeenAt: { $first: '$createdAt' } }`

     The match and sort line up with the existing `{ projectId, type, _id: -1 }` index, so MongoDB can jump
     from one type to the next instead of reading every event. Its plan should be a `DISTINCT_SCAN`. I'll
     check that with `explain()` during the build and report it.
   - **Counts for the last 24 hours:** `$match { projectId, createdAt: { $gte: now - 24h }, type: /^<q>/ }`,
     then `$group { _id: '$type', n: { $sum: 1 } }`. This uses the new index.
   - **The prefix:** `q` has every `.` escaped before it goes into the anchored regex, so `payment.` doesn't
     also match `payment_refund`. An anchored, case-sensitive prefix regex can use the index.
   - **Merge:** each type gets `count24h` (0 when it's missing from the second result), then the result is
     sorted as described above.

   `lastSeenAt` is the `createdAt` of the type's newest event by `_id`. Ids are time-ordered, so this is the
   last time the type was seen.

4. **`apps/api/src/routes/eventTypes.ts`** (new) exports `eventTypeRoutes()`, following the existing
   routers. It has a single `GET /` that runs `parse(listEventTypesQuerySchema, req.query)` and
   `listEventTypes(auth(req).projectId, q)`, and returns `{ data }`.

5. **`apps/api/src/app.ts`.** Mount `protectedRoutes.use('/event-types', eventTypeRoutes())`. It sits behind
   `authenticate`, like `GET /v1/events`, so both dashboard sessions and API keys can call it. Errors (400
   from validation, 401 from auth) come from the existing handlers in the standard shape.

6. **`apps/api/test/integration/api.test.ts`.** A new `describe('event types')`, with Supertest against the
   app as in the existing tests:
   - **Counts and order.**
     - Send `payment.succeeded` ×3, `invoice.paid` ×3 and `payment.failed` ×2.
     - Move 2 of the `invoice.paid` events (the 2 oldest by id) and both `payment.failed` events 2 days into
       the past.
     - The backdating goes through `Event.collection.updateMany`, because Mongoose doesn't allow updates to
       `createdAt` through the model.
     - Expect `payment.succeeded` 3, `invoice.paid` 1, `payment.failed` 0, in that order. Each `lastSeenAt`
       should equal the `createdAt` of that type's newest event.
   - **Scoping.** A second user sends `payment.succeeded` and a type of their own. My list doesn't include
     their type, and my counts don't include their events.
   - **Empty project.** A new user gets `200 { "data": [] }`.
   - **`q` filtering.**
     - `?q=payment` returns only the `payment.*` types.
     - `?q=payment.` excludes a `payment_refund` type, which checks that the dot is escaped.
     - `?q=zzz` returns `[]`.
     - `?q=Pay*` returns 400 `VALIDATION_FAILED`, with `details[0].field === "q"`.
   - **No auth.** A request with no token gets 401 with the standard `{ error: { code, message } }` shape.

## Risks

- **Building the new index.** It's built when the app starts (`autoIndex`), which takes a while on a large
  `events` collection.
- **The list of types.** Its cost grows with the number of distinct types, not the number of events, if
  `DISTINCT_SCAN` is used. If `explain()` shows it isn't, the query is still correct but reads all of the
  project's events. I'll report that rather than work around it.
- **Out of scope:** dashboard UI for the endpoint, pagination (the number of types per project is small),
  and README API table. I'll add a README line only if you want one.

## Verification

All commands are in Command Prompt syntax:

- `set MONGO_URL=mongodb://localhost:27017&& npx vitest run apps/api/test/integration/api.test.ts`: all API
  tests pass, including the new `event types` ones.
- `set MONGO_URL=mongodb://localhost:27017&& npx vitest run`: the full suite passes.
- `npm run typecheck`: no errors.
- `npx eslint apps/api/src packages/core/src apps/api/test/integration/api.test.ts`: clean.
