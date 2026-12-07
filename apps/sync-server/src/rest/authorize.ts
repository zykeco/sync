import { createHash, timingSafeEqual } from 'node:crypto';

import { apiErrorResponse, type Authorize, type Principal, type Scope } from '@zykeco/data-api';
import type { ApiKey } from '../env.js';
import { bearerToken } from '../routes/auth.js';

export interface RestCredentials {
  readSecret: string;
  writeSecret: string;
  apiKeys: readonly ApiKey[];
}

interface Credential {
  digest: Buffer;
  scopes: readonly Scope[];
  keyId?: string;
}

const UNAUTHORIZED_HEADERS = { 'www-authenticate': 'Bearer realm="zyke"' };

const digestOf = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Resolves the caller of a `/v1` request on the self-hosted server: the single
 * owner, by a secret from the environment.
 *
 * - `WRITE_SECRET` and `READ_SECRET` hold `data:read`: the only scope that
 *   means anything here (the self-hosted server has no webhooks).
 * - Each `API_KEYS` entry holds `data:read`; its name is the `keyId`.
 *
 * The presented token is compared with every credential, each as a SHA-256
 * digest with `timingSafeEqual` and without stopping at the first match, so
 * the answer time says nothing about which secret, or how much of one,
 * matched. The header must be exactly `Bearer <token>` (`bearerToken`).
 * Tokens are never logged. Answers 401 `unauthorized` or 403
 * `insufficient_scope`.
 */
export function createRestAuthorize(credentials: RestCredentials): Authorize<Principal> {
  const known: Credential[] = [
    { digest: digestOf(credentials.writeSecret), scopes: ['data:read'] },
    { digest: digestOf(credentials.readSecret), scopes: ['data:read'] },
    ...credentials.apiKeys.map((key) => ({
      digest: digestOf(key.secret),
      scopes: ['data:read'] as const,
      keyId: key.name,
    })),
  ];

  return (c, scope) => {
    const token = bearerToken(c.req.header('authorization'));
    let match: Credential | undefined;
    if (token !== undefined) {
      const presented = digestOf(token);
      for (const credential of known) {
        // The comparison runs for every credential; only the first match counts.
        if (timingSafeEqual(presented, credential.digest) && match === undefined) {
          match = credential;
        }
      }
    }
    if (match === undefined) {
      return apiErrorResponse(
        401,
        'unauthorized',
        'a valid bearer token is required',
        undefined,
        UNAUTHORIZED_HEADERS,
      );
    }
    if (scope !== null && !match.scopes.includes(scope)) {
      return apiErrorResponse(
        403,
        'insufficient_scope',
        `this credential lacks the scope ${scope}`,
      );
    }
    return {
      scopes: match.scopes,
      ...(match.keyId !== undefined ? { keyId: match.keyId } : {}),
    };
  };
}
