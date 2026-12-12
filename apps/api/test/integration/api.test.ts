import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { Delivery, Endpoint } from '@hookrelay/core';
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
