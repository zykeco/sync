import { verifySecret, type AccessLevel, type AuthConfig } from '@zykeco/server-core';
import type { Context, MiddlewareHandler } from 'hono';

export interface AuthEnv {
  Variables: Record<string, never>;
}

function extractBearer(c: Context): string | undefined {
  const header = c.req.header('authorization') ?? c.req.header('Authorization');
  if (!header) return undefined;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return undefined;
  return token;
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
