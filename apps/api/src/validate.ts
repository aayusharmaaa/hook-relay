import type { ZodTypeAny, z } from 'zod';
import { AppError } from './errors.js';

/** Parses input with a Zod schema, or throws a 400 listing every invalid field. */
export function parse<S extends ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      'Request is invalid',
      result.error.issues.map((i) => ({ field: i.path.join('.') || null, message: i.message })),
    );
  }
  return result.data;
}
