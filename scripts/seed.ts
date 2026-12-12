/**
 * Seeds a demo account: user, API key, the Chaos Receiver endpoint, and a burst of events.
 *
 *   npm run seed                       # 30 events against http://localhost:3001
 *   npm run seed -- --events 200
 *
 * Login afterwards with demo@hookrelay.dev / demo-password.
 */
import { randomUUID } from 'node:crypto';

const API = process.env.API_URL ?? 'http://localhost:3001';
const RECEIVER = process.env.RECEIVER_URL ?? 'http://localhost:4000';
// Where the *worker* reaches the receiver. In Docker Compose that's the service name.
const RECEIVER_INTERNAL = process.env.RECEIVER_INTERNAL_URL ?? 'http://receiver:4000';
const COUNT = Number(process.argv[process.argv.indexOf('--events') + 1]) || 30;
const EMAIL = 'demo@hookrelay.dev';
const PASSWORD = 'demo-password';

async function call<T>(path: string, init: RequestInit & { token?: string; json?: unknown; base?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch((init.base ?? API) + path, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  const body = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status}: ${JSON.stringify(body)}`);
  return body as T;
}

async function main() {
  let token: string;
  try {
    token = (
      await call<{ data: { token: string } }>('/v1/auth/login', { method: 'POST', json: { email: EMAIL, password: PASSWORD } })
    ).data.token;
    console.log(`Signed in as ${EMAIL}`);
  } catch {
    token = (
      await call<{ data: { token: string } }>('/v1/auth/register', {
        method: 'POST',
        json: { name: 'Demo', email: EMAIL, password: PASSWORD },
      })
    ).data.token;
    console.log(`Created ${EMAIL}`);
  }

  const key = (await call<{ data: { key: string } }>('/v1/api-keys', { method: 'POST', token, json: { name: 'Seed script' } }))
    .data.key;

  const url = `${RECEIVER_INTERNAL}/hooks/demo`;
  const endpoints = (await call<{ data: { id: string; url: string }[] }>('/v1/endpoints', { token })).data;
  let endpoint = endpoints.find((e) => e.url === url);
  let secret: string;
  if (endpoint) {
    secret = (await call<{ data: { secret: string } }>(`/v1/endpoints/${endpoint.id}/secret`, { token })).data.secret;
  } else {
    const created = await call<{ data: { id: string; url: string; secret: string } }>('/v1/endpoints', {
      method: 'POST',
      token,
      json: { url, description: 'Chaos Receiver (demo)', eventTypes: ['*'] },
    });
    endpoint = created.data;
    secret = created.data.secret;
  }
  await call(`/secrets/demo`, { method: 'PUT', base: RECEIVER, json: { secret } });
  console.log(`Endpoint ${endpoint.id} -> ${url} (receiver knows its secret)`);

  const types = ['payment.succeeded', 'payment.failed', 'invoice.paid', 'customer.created'];
  const started = Date.now();
  await Promise.all(
    Array.from({ length: COUNT }, (_, i) =>
      call('/v1/events', {
        method: 'POST',
        token: key,
        headers: { 'Idempotency-Key': randomUUID() },
        json: { type: types[i % types.length], payload: { orderId: `ord_${i}`, amount: (i + 1) * 100, currency: 'INR' } },
      }),
    ),
  );
  console.log(`Sent ${COUNT} events in ${Date.now() - started} ms. Open http://localhost:5173`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
