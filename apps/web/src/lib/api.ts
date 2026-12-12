export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';
/** Where the browser reaches the Chaos Receiver. */
export const RECEIVER_URL = import.meta.env.VITE_RECEIVER_URL ?? 'http://localhost:4000';
/** Where the worker reaches the Chaos Receiver (in Docker Compose: http://receiver:4000). */
export const RECEIVER_INTERNAL_URL = import.meta.env.VITE_RECEIVER_INTERNAL_URL ?? 'http://localhost:4000';

const TOKEN_KEY = 'hookrelay.token';

export const tokenStore = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (token: string | null) => {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage unavailable: the session lasts until reload */
    }
  },
};

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: { field: string | null; message: string }[],
  ) {
    super(message);
  }
}

let onUnauthorized: () => void = () => undefined;
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

async function request<T>(base: string, path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = tokenStore.get();
  if (token && base === API_URL) headers.set('Authorization', `Bearer ${token}`);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');

  let res: Response;
  try {
    res = await fetch(base + path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  } catch {
    throw new ApiError(0, 'NETWORK', `Can't reach ${base}. Is it running?`);
  }

  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && base === API_URL) onUnauthorized();
    const err = body?.error;
    throw new ApiError(res.status, err?.code ?? 'ERROR', err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return body as T;
}

export const api = {
  get: <T>(path: string) => request<T>(API_URL, path),
  post: <T>(path: string, json?: unknown, headers?: Record<string, string>) =>
    request<T>(API_URL, path, { method: 'POST', json: json ?? {}, headers }),
  patch: <T>(path: string, json: unknown) => request<T>(API_URL, path, { method: 'PATCH', json }),
  del: (path: string) => request<void>(API_URL, path, { method: 'DELETE' }),
};

export const receiverApi = {
  get: <T>(path: string) => request<T>(RECEIVER_URL, path),
  put: <T>(path: string, json: unknown) => request<T>(RECEIVER_URL, path, { method: 'PUT', json }),
  del: (path: string) => request<void>(RECEIVER_URL, path, { method: 'DELETE' }),
};

// ---- Response types ----

export type DeliveryStatus = 'pending' | 'in_flight' | 'retrying' | 'succeeded' | 'dead';

export interface Health {
  attempts24h: number;
  successRate24h: number | null;
  dead: number;
  backlog: number;
}

export interface Endpoint {
  id: string;
  url: string;
  description: string;
  eventTypes: string[];
  status: 'active' | 'paused' | 'disabled';
  disabledReason: string | null;
  circuit: { state: 'closed' | 'open' | 'half_open'; failures: number; openUntil: string | null };
  createdAt: string;
  health?: Health;
}

export interface Attempt {
  id: string;
  n: number;
  url: string;
  requestHeaders: Record<string, string>;
  responseStatus: number | null;
  responseHeaders: Record<string, string>;
  responseBody: string | null;
  durationMs: number;
  error: string | null;
  outcome: 'success' | 'retry' | 'fail' | 'gone';
  workerId: string;
  at: string;
}

export interface Delivery {
  id: string;
  eventId: string;
  endpointId: string;
  eventType: string;
  status: DeliveryStatus;
  attemptCount: number;
  totalAttempts: number;
  replays: number;
  nextAttemptAt: string;
  lastStatusCode: number | null;
  lastError: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  endpointUrl?: string | null;
}

export interface EventSummary {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  createdAt: string;
  deliveryStatuses: DeliveryStatus[];
}

export interface EventDetail extends Omit<EventSummary, 'deliveryStatuses'> {
  deliveries: (Delivery & { endpoint: { id: string; url: string; description: string }; attempts: Attempt[] })[];
}

export interface Overview {
  events24h: number;
  attempts24h: number;
  successRate24h: number | null;
  p95LatencyMs: number | null;
  deliveries: { pending: number; inFlight: number; retrying: number; succeeded: number; dead: number };
  throughput: { minute: string; succeeded: number; retried: number; failed: number }[];
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
