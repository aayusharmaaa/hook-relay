import type { NextFunction, Request, Response } from 'express';
import { IdempotencyConflictError, SsrfError, mongoose } from '@hookrelay/core';
import type { Logger } from 'pino';
import { AppError } from '../errors.js';

/**
 * One place that turns any thrown error into the API's error shape:
 *   { "error": { "code": "VALIDATION_FAILED", "message": "...", "details": [...] } }
 * Unexpected errors are logged in full but reported to the client as a generic 500.
 */
export function errorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const appError = toAppError(err);
    if (appError.status >= 500) {
      logger.error({ err, path: req.path, method: req.method }, 'Unhandled error');
    }
    res.status(appError.status).json({
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details !== undefined ? { details: appError.details } : {}),
      },
    });
  };
}

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof SsrfError) return new AppError(422, 'URL_NOT_ALLOWED', err.message);
  if (err instanceof IdempotencyConflictError) return new AppError(409, 'IDEMPOTENCY_KEY_REUSED', err.message);
  if (err instanceof mongoose.Error.ValidationError) {
    return new AppError(
      400,
      'VALIDATION_FAILED',
      'Request is invalid',
      Object.values(err.errors).map((e) => ({ field: e.path, message: e.message })),
    );
  }
  if (err instanceof mongoose.Error.CastError) return new AppError(400, 'INVALID_ID', `Invalid value for ${err.path}`);
  // body-parser errors carry a status and a type
  const parserErr = err as { type?: string; status?: number };
  if (parserErr.type === 'entity.parse.failed') return new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  if (parserErr.type === 'entity.too.large') return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
  return new AppError(500, 'INTERNAL_ERROR', 'Something went wrong on our side');
}

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` } });
}
