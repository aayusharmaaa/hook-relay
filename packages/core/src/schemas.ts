import { z } from 'zod';

/** Request schemas shared by the API (validation) and the dashboard (types). */

export const EVENT_TYPE_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;
const EVENT_FILTER_PATTERN = /^(\*|[a-z0-9_]+(\.[a-z0-9_]+)*(\.\*)?)$/;

export const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

export const apiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

const eventTypeFilters = z
  .array(
    z
      .string()
      .trim()
      .max(100)
      .regex(EVENT_FILTER_PATTERN, 'Use "*", an event type like "payment.succeeded", or a prefix like "payment.*"'),
  )
  .min(1)
  .max(50);

export const endpointCreateSchema = z.object({
  url: z.string().trim().url().max(2048),
  description: z.string().trim().max(200).optional().default(''),
  eventTypes: eventTypeFilters.optional().default(['*']),
});

export const endpointUpdateSchema = z
  .object({
    url: z.string().trim().url().max(2048),
    description: z.string().trim().max(200),
    eventTypes: eventTypeFilters,
    status: z.enum(['active', 'paused']),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

export const eventCreateSchema = z.object({
  type: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(EVENT_TYPE_PATTERN, 'Event type must be lowercase words separated by dots, e.g. "payment.succeeded"'),
  payload: z.record(z.unknown()),
});

export const idempotencyKeySchema = z.string().trim().min(1, 'Idempotency-Key header is required').max(255);

export const deliveryStatuses = ['pending', 'in_flight', 'retrying', 'succeeded', 'dead'] as const;
export type DeliveryStatus = (typeof deliveryStatuses)[number];

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(64).optional(),
});

export const listEventsQuerySchema = listQuerySchema.extend({
  type: z.string().max(100).optional(),
  status: z.enum(deliveryStatuses).optional(),
  endpointId: z.string().max(64).optional(),
});

export const listDeliveriesQuerySchema = listQuerySchema.extend({
  status: z.enum(deliveryStatuses).optional(),
  endpointId: z.string().max(64).optional(),
});

export const listEventTypesQuerySchema = z.object({
  /** Prefix filter. Same characters as an event type, so any prefix of a real type is valid. */
  q: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_.]+$/, 'q must be the start of an event type: lowercase letters, digits, "_" and "."')
    .optional(),
});

export const bulkReplaySchema = z.union([
  z.object({ deliveryIds: z.array(z.string().max(64)).min(1).max(500) }),
  z.object({ endpointId: z.string().max(64).optional(), all: z.literal(true) }),
]);

export type RegisterInput = z.infer<typeof registerSchema>;
export type EndpointCreateInput = z.infer<typeof endpointCreateSchema>;
export type EndpointUpdateInput = z.infer<typeof endpointUpdateSchema>;
export type EventCreateInput = z.infer<typeof eventCreateSchema>;
