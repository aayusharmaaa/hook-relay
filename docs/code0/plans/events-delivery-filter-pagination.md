# Fix list pagination: delivery-filtered events, and no trailing empty page

## Context

1. **Missed events.** `GET /v1/events?status=…` or `?endpointId=…` (`apps/api/src/routes/events.ts:46-57`)
   loads only the newest `limit * 5` matching deliveries, turns them into a set of event ids, and pages over
   that set. Once more than `limit * 5` deliveries match, older matching events never appear on any page, and
   pagination ends early.
2. **Trailing empty page.** `page()` (`apps/api/src/serialize.ts:10`) returns a `nextCursor` whenever a page
   is full. When the total is an exact multiple of `limit`, the client fetches one more page that comes back
   empty. On the Events screen (`apps/web/src/pages/Events.tsx:112`), that's a **Load more** button that loads
   nothing. All three paged lists have this problem: unfiltered events, filtered events and
   `GET /v1/deliveries`.

## Decisions

- **Filtered events: cursor on `eventId` over an index, not an aggregation.** You offered both, and I chose.
  - Deliveries are read in `eventId` descending order, starting below the cursor.
  - Consecutive deliveries of the same event are collapsed into one.
  - The scan stops as soon as enough distinct events have been found.
  - Each page reads about `limit × (matching deliveries per event)` index entries, so the cost is the same
    however deep you page.
  - Rejected, the aggregation that groups deliveries by `eventId`. Its `$group` blocks: it reads every
    matching delivery older than the cursor on every page, so cost grows without bound, and a large
    dead-letter queue could hit the 100 MB `$group` memory limit. MongoDB can't push the `$limit` down past
    the `$group`.
- **Trailing empty page: fix it on every paged list (your choice A).** Fetch `limit + 1`, return `limit`, and
  set `nextCursor` only if the extra item exists. Fixing only the filtered path would leave the three lists
  behaving differently.

## Approach

1. **`packages/core/src/models/delivery.ts`.** Add two indexes:
   - `{ projectId: 1, status: 1, eventId: -1 }` for `?status=`
   - `{ projectId: 1, endpointId: 1, eventId: -1 }` for `?endpointId=`. When `status` is also given, it is
     checked against each delivery the index finds; the sort still comes from the index.

   The existing `{ projectId, status, _id: -1 }` index stays for `GET /v1/deliveries`.

2. **`apps/api/src/serialize.ts`.** `page(items, limit)` now expects up to `limit + 1` items:
   - It returns `items.slice(0, limit)`.
   - It sets `nextCursor` to the id of item `limit` (the last one returned) only when `items.length > limit`,
     otherwise `null`.
   - The response shape (`{ data, nextCursor }`) is unchanged.

3. **`apps/api/src/routes/deliveries.ts`.** `GET /` queries `.limit(q.limit + 1)`. Endpoint URLs are looked up
   only for the deliveries that will be returned.

4. **`apps/api/src/routes/events.ts`.**
   - **Unfiltered path:** `.limit(q.limit + 1)`, then `page()`. Delivery summaries are computed only for the
     returned events.
   - **`status`/`endpointId` path:**
     - Replace the `limit * 5` lookup with a batched scan. Find deliveries matching
       `{ projectId, status?, endpointId?, eventType: q.type?, eventId: { $lt: before } }`, projecting only
       `eventId`, sorted `{ eventId: -1 }`, in batches of `(limit + 1) * 2`.
     - Add an `eventId` only when it differs from the last one added. Duplicates are adjacent because of the
       sort.
     - Stop at `limit + 1` distinct ids, or when a batch comes back short.
     - Otherwise continue with `before` = the batch's last `eventId`. The `$lt` skips that event's deliveries
       still unread, which is correct because the event is already on the list. That is what makes
       "3 deliveries, 2 dead" appear once even when a batch boundary splits them.
     - Load events for the first `limit` ids, sorted `{ _id: -1 }`.
     - `nextCursor` = `ids[limit - 1]` when `limit + 1` ids were found, otherwise `null`. It comes from the ids,
       not the event documents, so an event with deliveries but no event document can't stop pagination
       early.

5. **`apps/api/test/integration/api.test.ts`.** In the `events` describe, add a small helper that follows
   `nextCursor` to the end, with a guard against looping forever, and records every page. Then add these tests:
   - **Old matches are found.** 200 events with one endpoint. The deliveries of the 30 oldest by id are
     `dead`, the rest `pending`. Paging `?status=dead&limit=10` returns exactly those 30, with no duplicates,
     newest first. The old code returns 0 here.
   - **Several matching deliveries per event, across batch boundaries.** 5 endpoints, 8 events. Newest first
     by id, each event has this many `dead` deliveries: `5, 3, 3, 1, 5, 2, 3, 1`; the rest stay `pending`.
     Paging `?status=dead` with each `limit` from 1 to 4 must return the 8 events exactly once, newest first,
     and end with `nextCursor: null`. The test has a 10 s timeout. A batch holds `(limit + 1) × 2` deliveries,
     so this data reaches the continuation path in two different ways:
     - `limit=1` (batch of 4): event 1's 5 dead deliveries fill the whole first batch. That's 1 distinct event
       of the 2 needed, so the scan must continue past an event that fills a batch on its own. Here `$lte`
       would fetch the same batch forever.
     - `limit=3` (batch of 8):
       - The first batch is event 1 (5) plus event 2 (3), so 2 distinct events of the 4 needed. The scan
         continues.
       - The second batch is event 3 (3), event 4 (1), then 4 of event 5's 5 deliveries. It ends partway
         through an event.

     The earlier design (at most 2 dead per event) never reached the continuation path. A full batch then
     always held at least `limit + 1` distinct events.
   - **No trailing empty page.** 20 events:
     - `GET /v1/events?limit=10` gives 2 pages, and the second has `nextCursor: null`.
     - The same with `?status=dead&limit=10` after all 20 are marked dead.
     - The same with `GET /v1/deliveries?limit=10`.
     - `limit=7` gives pages of 7, 7 and 6, and the last `nextCursor` is null.

## Risks

- **Building the new indexes.** Mongoose builds them when the app starts (`autoIndex`). On a large existing
  `deliveries` collection that build takes a while.
- **One extra row per request.** Each list query now reads `limit + 1` rows. That's negligible.
- **Dashboard pages.** The Dlq, EndpointDetail and Overview pages read only `data`, which still holds at most
  `limit` items. Only the Events page reads `nextCursor`. No dashboard change is needed.

## Verification

- **Checks that the tests can fail**, each run with the API test command below, the code restored afterwards,
  and each failure output reported:
  - **On the current route, before the rewrite:** the 200-event test fails (it returns 0 of 30).
  - **`$lt` → `$lte` in the scan's continuation:** the batch-boundary test fails on its 10 s timeout at
    `limit=1`. In the "partway through an event" case, `$lte` is harmless: the re-read deliveries sit next to
    each other at the front of the batch and the duplicate check drops them. So the "one event fills a whole
    batch" case is the one that catches it.
  - **No continuation (stop after the first batch):** the batch-boundary test fails, with missing events
    and an early null `nextCursor`.
  - **Adjacent-duplicate check removed:** the batch-boundary test fails with repeated events.
- `$env:MONGO_URL='mongodb://localhost:27017'; npx vitest run apps/api/test/integration/api.test.ts`:
  every test passes on the restored code, including the new ones.
- `$env:MONGO_URL='mongodb://localhost:27017'; npx vitest run`: the full suite passes.
- `npm run typecheck`: no errors.
- `npx eslint apps/api/src packages/core/src/models/delivery.ts apps/api/test/integration/api.test.ts`: clean.
