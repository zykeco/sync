import type { Context } from 'hono';

/** What a credential may do on `/v1`. */
export const SCOPES = ['data:read', 'webhooks:read', 'webhooks:write'] as const;
export type Scope = (typeof SCOPES)[number];

export function isScope(value: unknown): value is Scope {
  return typeof value === 'string' && (SCOPES as readonly string[]).includes(value);
}

/**
 * The caller, as the server's `authorize` resolved it. Servers may extend it
 * (the user id, the key row), the data API reads only these fields.
 */
export interface Principal {
  scopes: readonly Scope[];
  /** The API key's public id, when the caller used a key. */
  keyId?: string | null;
}

/** Which server answers: part of `/v1/whoami`. */
export type ServerKind = 'zyke-cloud' | 'self-hosted';

/**
 * Resolves the caller of a request. `scope` is the scope the endpoint needs,
 * or `null` for an endpoint any valid credential may call (`/v1/whoami`).
 * Answer the principal, or a `Response` (use `apiErrorResponse`) to refuse:
 * `401 unauthorized` without a valid credential, `403 insufficient_scope` when
 * the credential lacks `scope`.
 */
export type Authorize<P extends Principal> = (
  c: Context,
  scope: Scope | null,
) => P | Response | Promise<P | Response>;
