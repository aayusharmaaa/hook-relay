import type { NextFunction, Request, Response } from 'express';
import { User } from '@hookrelay/core';
import { forbidden, unauthorized } from '../errors.js';
import { API_KEY_PREFIX, findApiKey, verifyToken } from '../services/auth.js';

export interface AuthContext {
  /** Every resource belongs to a project. Each user has one project, keyed by their user ID. */
  projectId: string;
  via: 'jwt' | 'api_key';
  userId?: string;
  apiKeyId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

/**
 * Accepts either a dashboard session (JWT) or an API key, both as `Authorization: Bearer ...`.
 * API keys are recognised by their `hr_live_` prefix.
 */
export function authenticate(jwtSecret: string) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw unauthorized();

    if (token.startsWith(API_KEY_PREFIX)) {
      const key = await findApiKey(token);
      if (!key) throw unauthorized('Invalid or revoked API key');
      req.auth = { projectId: key.projectId, via: 'api_key', apiKeyId: key._id };
      return next();
    }

    const claims = verifyToken(token, jwtSecret);
    if (!claims) throw unauthorized('Session expired or invalid, please sign in again');
    const exists = await User.exists({ _id: claims.sub });
    if (!exists) throw unauthorized('User no longer exists');
    req.auth = { projectId: claims.sub, via: 'jwt', userId: claims.sub };
    next();
  };
}

/** For routes an API key must not reach, such as minting more API keys. */
export function requireSession(req: Request, _res: Response, next: NextFunction) {
  if (req.auth?.via !== 'jwt') throw forbidden('This action requires a dashboard session, not an API key');
  next();
}

export function auth(req: Request): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
