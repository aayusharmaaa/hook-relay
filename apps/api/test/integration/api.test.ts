import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { Delivery, Endpoint, Event } from '@hookrelay/core';
import { useTestDb } from '../../../../packages/core/test/helpers/db.js';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';

useTestDb();

const app = createApp(
  loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-at-least-16-chars',
    ALLOWED_PRIVATE_HOSTS: 'receiver',
    ALLOW_HTTP_ENDPOINTS: 'false',
  }),
);

async function signUp(email = 'aayush@example.com') {
  const res = await request(app).post('/v1/auth/register').send({ name: 'Aayush', email, password: 'correct-horse' });
  expect(res.status).toBe(201);
  return res.body.data.token as string;
}

async function createEndpoint(token: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/v1/endpoints')
    .set('Authorization', `Bearer ${token}`)
    .send({ url: 'http://receiver:4000/hooks/demo', eventTypes: ['payment.*'], ...body });
}

describe('auth', () => {
  it('registers, logs in and returns the current user', async () => {
    await signUp();
    const login = await request(app).post('/v1/auth/login').send({ email: 'AAYUSH@example.com', password: 'correct-horse' });
    expect(login.status).toBe(200);
    const me = await request(app).get('/v1/auth/me').set('Authorization', `Bearer ${login.body.data.token}`);
    expect(me.body.data).toMatchObject({ name: 'Aayush', email: 'aayush@example.com' });
  });

  it('rejects a duplicate email with 409', async () => {
    await signUp();
    const res = await request(app)
      .post('/v1/auth/register')
      .send({ name: 'X', email: 'aayush@example.com', password: 'another-pass' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    await signUp();
    const wrongPass = await request(app).post('/v1/auth/login').send({ email: 'aayush@example.com', password: 'nope-nope' });
    const noUser = await request(app).post('/v1/auth/login').send({ email: 'ghost@example.com', password: 'nope-nope' });
    expect(wrongPass.status).toBe(401);
    expect(noUser.body.error.message).toBe(wrongPass.body.error.message);
  });

  it('validates input and lists every bad field', async () => {
    const res = await request(app).post('/v1/auth/register').send({ name: '', email: 'not-an-email', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details.map((d: { field: string }) => d.field).sort()).toEqual(['email', 'name', 'password']);
  });

  it('rejects requests without a valid token', async () => {
    expect((await request(app).get('/v1/endpoints')).status).toBe(401);
    expect((await request(app).get('/v1/endpoints').set('Authorization', 'Bearer garbage')).status).toBe(401);
  });
});

describe('endpoints', () => {
  it('creates an endpoint and returns its secret once', async () => {
    const token = await signUp();
    const res = await createEndpoint(token);
    expect(res.status).toBe(201);
    expect(res.body.data.secret).toMatch(/^whsec_/);

    const list = await request(app).get('/v1/endpoints').set('Authorization', `Bearer ${token}`);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].secrets).toBeUndefined();
  });

  it('blocks endpoint URLs pointing at private addresses (SSRF)', async () => {
    const token = await signUp();
    const res = await createEndpoint(token, { url: 'https://169.254.169.254/latest/meta-data' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('URL_NOT_ALLOWED');
  });

  it('requires https for untrusted hosts', async () => {
    const token = await signUp();
    const res = await createEndpoint(token, { url: 'http://93.184.216.34/hook' });
    expect(res.status).toBe(422);
  });

  it("does not let one user see another user's endpoints", async () => {
    const alice = await signUp('alice@example.com');
    const bob = await signUp('bob@example.com');
    const created = await createEndpoint(alice);
    const res = await request(app).get(`/v1/endpoints/${created.body.data.id}`).set('Authorization', `Bearer ${bob}`);
    expect(res.status).toBe(404);
  });

  it('rotates the secret and keeps the old one signing for 24 hours', async () => {
    const token = await signUp();
    const created = await createEndpoint(token);
    const rotated = await request(app)
      .post(`/v1/endpoints/${created.body.data.id}/rotate-secret`)
      .set('Authorization', `Bearer ${token}`);
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.secret).not.toBe(created.body.data.secret);

    const ep = await Endpoint.findById(created.body.data.id).select('+secrets').lean();
    expect(ep?.secrets).toHaveLength(2);
    expect(ep?.secrets[0]?.expiresAt).toBeInstanceOf(Date);
    expect(ep?.secrets[1]?.expiresAt).toBeNull();
  });
});

describe('events', () => {
  async function setup() {
    const token = await signUp();
    await createEndpoint(token);
    const key = await request(app).post('/v1/api-keys').set('Authorization', `Bearer ${token}`).send({ name: 'Backend' });
    expect(key.status).toBe(201);
    return { token, apiKey: key.body.data.key as string };
  }

  const send = (apiKey: string, idempotencyKey: string | null, body: Record<string, unknown>) => {
    const req = request(app).post('/v1/events').set('Authorization', `Bearer ${apiKey}`);
    if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
    return req.send(body);
  };

  it('accepts an event with an API key and fans it out', async () => {
    const { apiKey } = await setup();
    const res = await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: { amount: 4200 } });
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ type: 'payment.succeeded', deliveries: 1 });
    expect(res.body.data.id).toMatch(/^evt_/);
  });

  it('returns the original event for a repeated Idempotency-Key', async () => {
    const { apiKey } = await setup();
    const first = await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: { amount: 4200 } });
    const second = await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: { amount: 4200 } });
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await Delivery.countDocuments()).toBe(1);
  });

  it('rejects the same Idempotency-Key with a different body (409)', async () => {
    const { apiKey } = await setup();
    await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: { amount: 4200 } });
    const res = await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: { amount: 1 } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('requires an Idempotency-Key header', async () => {
    const { apiKey } = await setup();
    const res = await send(apiKey, null, { type: 'payment.succeeded', payload: {} });
    expect(res.status).toBe(400);
  });

  it('validates the event type format', async () => {
    const { apiKey } = await setup();
    const res = await send(apiKey, 'k', { type: 'Payment Succeeded!', payload: {} });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].field).toBe('type');
  });

  it('returns 400 for malformed JSON', async () => {
    const { apiKey } = await setup();
    const res = await request(app)
      .post('/v1/events')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Idempotency-Key', 'k')
      .set('Content-Type', 'application/json')
      .send('{"type": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('does not let an API key mint more API keys', async () => {
    const { apiKey } = await setup();
    const res = await request(app).post('/v1/api-keys').set('Authorization', `Bearer ${apiKey}`).send({ name: 'x' });
    expect(res.status).toBe(403);
  });

  it('rejects a revoked API key', async () => {
    const { token, apiKey } = await setup();
    const keys = await request(app).get('/v1/api-keys').set('Authorization', `Bearer ${token}`);
    await request(app).delete(`/v1/api-keys/${keys.body.data[0].id}`).set('Authorization', `Bearer ${token}`);
    const res = await send(apiKey, 'k', { type: 'payment.succeeded', payload: {} });
    expect(res.status).toBe(401);
  });

  it('returns an event with its deliveries for the timeline', async () => {
    const { token, apiKey } = await setup();
    const created = await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: { amount: 4200 } });
    const res = await request(app).get(`/v1/events/${created.body.data.id}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.deliveries).toHaveLength(1);
    expect(res.body.data.deliveries[0]).toMatchObject({ status: 'pending', attempts: [] });
    expect(res.body.data.deliveries[0].endpoint.url).toBe('http://receiver:4000/hooks/demo');
  });

  it('serves the overview stats', async () => {
    const { token, apiKey } = await setup();
    await send(apiKey, 'order-1', { type: 'payment.succeeded', payload: {} });
    const res = await request(app).get('/v1/stats/overview').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ events24h: 1, deliveries: { pending: 1 } });
    expect(res.body.data.throughput).toHaveLength(60);
  });

  describe('pagination', () => {
    /** Signs up, creates `endpoints` endpoints and `count` events. Returns event ids newest first. */
    async function seed(count: number, endpoints = 1) {
      const token = await signUp();
      for (let i = 0; i < endpoints; i++) {
        const ep = await createEndpoint(token, { url: `http://receiver:4000/hooks/ep${i}` });
        expect(ep.status).toBe(201);
      }
      const key = await request(app).post('/v1/api-keys').set('Authorization', `Bearer ${token}`).send({ name: 'k' });
      const ids: string[] = [];
      for (let start = 0; start < count; start += 25) {
        const batch = Array.from({ length: Math.min(25, count - start) }, (_, j) =>
          send(key.body.data.key, `evt-${start + j}`, { type: 'payment.succeeded', payload: { n: start + j } }),
        );
        for (const res of await Promise.all(batch)) {
          expect(res.status).toBe(202);
          ids.push(res.body.data.id);
        }
      }
      // Newest first, the order the API pages in (ids are compared as plain strings, as MongoDB does).
      return { token, ids: ids.sort().reverse() };
    }

    /** Follows nextCursor to the end and returns every page. */
    type Page = { data: { id: string }[]; nextCursor: string | null };

    async function pageAll(token: string, path: string, limit: number) {
      const pages: Page[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 100; i++) {
        const sep = path.includes('?') ? '&' : '?';
        const res: request.Response = await request(app)
          .get(`${path}${sep}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`)
          .set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        const body = res.body as Page;
        pages.push(body);
        cursor = body.nextCursor;
        if (!cursor) return pages;
      }
      throw new Error(`pagination of ${path} did not end after 100 pages`);
    }

    const allIds = (pages: { data: { id: string }[] }[]) => pages.flatMap((p) => p.data.map((d) => d.id));

    it('finds old matches when filtering by delivery status', async () => {
      const { token, ids } = await seed(200);
      const oldest30 = ids.slice(-30);
      await Delivery.updateMany({ eventId: { $in: oldest30 } }, { $set: { status: 'dead' } });

      const pages = await pageAll(token, '/v1/events?status=dead', 10);
      const found = allIds(pages);
      expect(new Set(found).size).toBe(found.length);
      expect(found).toEqual(oldest30);
      expect(pages.map((p) => p.data.length)).toEqual([10, 10, 10]);
    });

    it('finds old matches when status and type are combined', async () => {
      // Every delivery is dead, but only the 30 oldest events are payment.failed. A lookup that takes the
      // newest N dead deliveries before applying the type filter finds none of them.
      const { token, ids } = await seed(200);
      const oldest30 = ids.slice(-30);
      await Delivery.updateMany({}, { $set: { status: 'dead' } });
      await Event.updateMany({ _id: { $in: oldest30 } }, { $set: { type: 'payment.failed' } });
      await Delivery.updateMany({ eventId: { $in: oldest30 } }, { $set: { eventType: 'payment.failed' } });

      const pages = await pageAll(token, '/v1/events?status=dead&type=payment.failed', 10);
      expect(allIds(pages)).toEqual(oldest30);
      expect(pages.map((p) => p.data.length)).toEqual([10, 10, 10]);
    });

    it('keeps paging when each event has many matching deliveries', async () => {
      // 12 endpoints, all deliveries dead: the newest limit*5 deliveries can all belong to one event.
      const { token, ids } = await seed(4, 12);
      await Delivery.updateMany({}, { $set: { status: 'dead' } });

      const pages = await pageAll(token, '/v1/events?status=dead', 2);
      expect(allIds(pages)).toEqual(ids);
      expect(pages.map((p) => p.data.length)).toEqual([2, 2]);
    });

    it(
      'returns each event once when it has several matching deliveries across batch boundaries',
      async () => {
        // 5 endpoints, so 5 deliveries per event. Dead counts, newest first: with limit=1 (batches of 4)
        // event 1 fills a whole batch on its own; with limit=3 (batches of 8) a batch ends partway
        // through event 5. Both force the scan to continue into another batch.
        const deadCounts = [5, 3, 3, 1, 5, 2, 3, 1];
        const { token, ids } = await seed(deadCounts.length, 5);
        for (const [i, eventId] of ids.entries()) {
          const deliveries = await Delivery.find({ eventId }, { _id: 1 }).sort({ _id: 1 }).lean();
          expect(deliveries).toHaveLength(5);
          const dead = deliveries.slice(0, deadCounts[i]).map((d) => d._id);
          await Delivery.updateMany({ _id: { $in: dead } }, { $set: { status: 'dead' } });
        }

        for (const limit of [1, 2, 3, 4]) {
          const pages = await pageAll(token, '/v1/events?status=dead', limit);
          expect(allIds(pages), `limit=${limit}`).toEqual(ids);
          expect(pages.at(-1)!.nextCursor).toBeNull();
          // Full pages: repeated deliveries of one event must not take up slots meant for other events.
          const sizes = Array.from({ length: Math.ceil(ids.length / limit) }, (_, i) =>
            Math.min(limit, ids.length - i * limit),
          );
          expect(pages.map((p) => p.data.length), `limit=${limit}: page sizes`).toEqual(sizes);
        }
      },
      10_000,
    );

    it('ends with nextCursor null and no empty trailing page', async () => {
      const { token, ids } = await seed(20);
      const deliveryIds = (await Delivery.find({}, { _id: 1 }).lean()).map((d) => d._id).sort().reverse();

      const check = async (path: string, limit: number, sizes: number[], expected: string[]) => {
        const pages = await pageAll(token, path, limit);
        expect(pages.map((p) => p.data.length), `${path} limit=${limit}`).toEqual(sizes);
        expect(pages.at(-1)!.nextCursor).toBeNull();
        expect(allIds(pages)).toEqual(expected);
      };

      await check('/v1/events', 10, [10, 10], ids);
      await check('/v1/events', 7, [7, 7, 6], ids);
      await check('/v1/deliveries', 10, [10, 10], deliveryIds);
      await check('/v1/deliveries', 7, [7, 7, 6], deliveryIds);

      await Delivery.updateMany({}, { $set: { status: 'dead' } });
      await check('/v1/events?status=dead', 10, [10, 10], ids);
      await check('/v1/events?status=dead', 7, [7, 7, 6], ids);
    });
  });
});

describe('dead-letter queue', () => {
  it('bulk-replays dead deliveries', async () => {
    const token = await signUp();
    await createEndpoint(token);
    const key = await request(app).post('/v1/api-keys').set('Authorization', `Bearer ${token}`).send({ name: 'k' });
    for (const id of ['a', 'b']) {
      await request(app)
        .post('/v1/events')
        .set('Authorization', `Bearer ${key.body.data.key}`)
        .set('Idempotency-Key', id)
        .send({ type: 'payment.failed', payload: {} });
    }
    await Delivery.updateMany({}, { $set: { status: 'dead', attemptCount: 8 } });

    const res = await request(app).post('/v1/dlq/replay').set('Authorization', `Bearer ${token}`).send({ all: true });
    expect(res.body.data.replayed).toBe(2);
    expect(await Delivery.countDocuments({ status: 'pending', attemptCount: 0 })).toBe(2);
  });

  it('refuses to replay a delivery that is still pending', async () => {
    const token = await signUp();
    await createEndpoint(token);
    const key = await request(app).post('/v1/api-keys').set('Authorization', `Bearer ${token}`).send({ name: 'k' });
    await request(app)
      .post('/v1/events')
      .set('Authorization', `Bearer ${key.body.data.key}`)
      .set('Idempotency-Key', 'x')
      .send({ type: 'payment.failed', payload: {} });
    const d = await Delivery.findOne().lean();
    const res = await request(app).post(`/v1/deliveries/${d!._id}/replay`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(409);
  });
});

describe('event types', () => {
  /** Sends `count` events of `type` as the given user. */
  async function sendEvents(token: string, type: string, count: number) {
    for (let i = 0; i < count; i++) {
      const res = await request(app)
        .post('/v1/events')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', `${type}-${i}`)
        .send({ type, payload: { i } });
      expect(res.status).toBe(202);
    }
  }

  const listTypes = (token: string, query = '') =>
    request(app).get(`/v1/event-types${query}`).set('Authorization', `Bearer ${token}`);

  /** Moves events 2 days into the past. Through the raw collection: Mongoose won't update createdAt. */
  async function backdate(ids: string[]) {
    await Event.collection.updateMany(
      { _id: { $in: ids } } as Record<string, unknown>,
      { $set: { createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) } },
    );
  }

  /** The createdAt of the type's newest event, as the API serialises it. */
  async function newestCreatedAt(type: string) {
    const newest = await Event.findOne({ type }).sort({ _id: -1 }).lean();
    return newest!.createdAt.toISOString();
  }

  it('counts the last 24 hours, keeps quiet types, and sorts by count', async () => {
    const token = await signUp();
    await sendEvents(token, 'payment.succeeded', 3);
    await sendEvents(token, 'invoice.paid', 3);
    await sendEvents(token, 'payment.failed', 2);

    const invoices = await Event.find({ type: 'invoice.paid' }, { _id: 1 }).sort({ _id: 1 }).lean();
    const failed = await Event.find({ type: 'payment.failed' }, { _id: 1 }).lean();
    await backdate([...invoices.slice(0, 2), ...failed].map((e) => e._id));

    const res = await listTypes(token);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { type: 'payment.succeeded', count24h: 3, lastSeenAt: await newestCreatedAt('payment.succeeded') },
      { type: 'invoice.paid', count24h: 1, lastSeenAt: await newestCreatedAt('invoice.paid') },
      { type: 'payment.failed', count24h: 0, lastSeenAt: await newestCreatedAt('payment.failed') },
    ]);
  });

  it("only includes the caller's project", async () => {
    const mine = await signUp('me@example.com');
    const theirs = await signUp('them@example.com');
    await sendEvents(mine, 'payment.succeeded', 2);
    await sendEvents(theirs, 'payment.succeeded', 5);
    await sendEvents(theirs, 'their.secret_type', 1);

    const res = await listTypes(mine);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ type: 'payment.succeeded', count24h: 2 });
  });

  it('returns an empty list for a project with no events', async () => {
    const token = await signUp();
    const res = await listTypes(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [] });
  });

  it('filters by prefix with ?q=', async () => {
    const token = await signUp();
    // Distinct counts, so the order doesn't depend on timestamps.
    await sendEvents(token, 'payment.succeeded', 3);
    await sendEvents(token, 'payment.failed', 2);
    await sendEvents(token, 'payment_refund.created', 1);
    await sendEvents(token, 'invoice.paid', 4);

    const types = async (query: string) => {
      const res = await listTypes(token, query);
      expect(res.status).toBe(200);
      return res.body.data.map((t: { type: string }) => t.type);
    };

    expect(await types('?q=payment')).toEqual(['payment.succeeded', 'payment.failed', 'payment_refund.created']);
    // "." is literal: it must not match the "_" in payment_refund.
    expect(await types('?q=payment.')).toEqual(['payment.succeeded', 'payment.failed']);
    expect(await types('?q=invoice.paid')).toEqual(['invoice.paid']);
    expect(await types('?q=zzz')).toEqual([]);
  });

  it('rejects an invalid ?q= with the standard error shape', async () => {
    const token = await signUp();
    const res = await listTypes(token, '?q=Pay*');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details[0].field).toBe('q');
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/v1/event-types');
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
  });
});
