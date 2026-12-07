import { verifySecret, type AccessLevel, type AuthConfig } from '@zykeco/server-core';
import type { Context, MiddlewareHandler } from 'hono';

export interface AuthEnv {
  Variables: Record<string, never>;
}

/** Exactly `Bearer <token>`: one token, no further components. */
const BEARER = /^Bearer +(\S+)$/i;

/**
 * The token of an `Authorization: Bearer <token>` header, or undefined. A
 * header with anything after the token (`Bearer a b`) carries no token at
 * all, so no credential can hide behind or in front of another one. Shared
 * by the sync routes and the REST data API, so both read one credential the
 * same way.
 */
export function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  return BEARER.exec(header.trim())?.[1];
}

function extractBearer(c: Context): string | undefined {
  return bearerToken(c.req.header('authorization'));
}

export function requireAuth(level: AccessLevel, auth: AuthConfig): MiddlewareHandler {
  return async (c, next) => {
    const presented = extractBearer(c);
    if (!verifySecret(presented, level, auth)) {
      return c.json({ code: 'unauthorized', message: 'invalid or missing bearer token' }, 401);
    }
    await next();
  };
}
