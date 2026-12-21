import {
  accessOfGroups,
  allowsGroup,
  FULL_ACCESS,
  OPTIONAL_SHARING_GROUPS,
  SHARING_GROUPS,
  sharedGroups,
  type GroupAccess,
  type SharingGroup,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import type { Context } from 'hono';

type OptionalSharingGroup = (typeof OPTIONAL_SHARING_GROUPS)[number];

/** `data:read:<group>`: read one group of the user's data (and `basics`, which every data scope implies). */
export type GroupScope = `data:read:${OptionalSharingGroup}`;

/**
 * What a credential may do on `/v1`.
 *
 * - `data:read`: every group of the user's data, including groups a later
 *   version adds. Keys and connections made before group scopes keep it.
 * - `data:read:<group>`: one group (plus `basics`).
 * - `webhooks:read`, `webhooks:write`: the webhook management routes.
 */
export type Scope = 'data:read' | GroupScope | 'webhooks:read' | 'webhooks:write';

export const SCOPES: readonly Scope[] = [
  'data:read',
  ...OPTIONAL_SHARING_GROUPS.map((g): GroupScope => `data:read:${g}`),
  'webhooks:read',
  'webhooks:write',
];

const SCOPE_SET: ReadonlySet<string> = new Set(SCOPES);

export function isScope(value: unknown): value is Scope {
  return typeof value === 'string' && SCOPE_SET.has(value);
}

/** `data:read` or a group scope. */
export function isDataScope(scope: Scope): scope is 'data:read' | GroupScope {
  return scope === 'data:read' || scope.startsWith('data:read:');
}

export function scopeOfGroup(group: OptionalSharingGroup): GroupScope {
  return `data:read:${group}`;
}

/**
 * Whether `scopes` meet `required`. `data:read` as a requirement is the entry
 * check of the data routes: any data scope meets it, and the read layer then
 * limits the answer to the groups the scopes grant. Every other scope must be
 * held exactly.
 */
export function hasScope(scopes: readonly Scope[], required: Scope): boolean {
  if (required === 'data:read') return scopes.some(isDataScope);
  return scopes.includes(required);
}

/**
 * The groups `scopes` grant: `null` without any data scope, full access with
 * `data:read`, otherwise the granted groups plus `basics`.
 */
export function accessOfScopes(scopes: readonly Scope[]): GroupAccess | null {
  if (scopes.includes('data:read')) return FULL_ACCESS;
  const groups = scopes
    .filter((s): s is GroupScope => s.startsWith('data:read:'))
    .map((s) => s.slice('data:read:'.length) as SharingGroup);
  return groups.length > 0 ? accessOfGroups(groups) : null;
}

/** What `/v1/whoami` and `/v1/data/collections` say about sharing, for one caller. */
export interface SharingSummary {
  mode: 'all' | 'custom';
  groups: { id: SharingGroup; shared: boolean; accessible: boolean }[];
}

export function sharingSummary(
  manifest: SharingManifest,
  scopes: readonly Scope[],
): SharingSummary {
  const shared = new Set(sharedGroups(manifest));
  const granted = accessOfScopes(scopes);
  return {
    mode: manifest.mode,
    groups: SHARING_GROUPS.map((id) => ({
      id,
      shared: shared.has(id),
      accessible: shared.has(id) && granted !== null && allowsGroup(granted, id),
    })),
  };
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
 * Check it with {@link hasScope}, never `includes`: `data:read` is met by any
 * data scope. Answer the principal, or a `Response` (use `apiErrorResponse`)
 * to refuse: `401 unauthorized` without a valid credential, `403
 * insufficient_scope` when the credential lacks `scope`.
 */
export type Authorize<P extends Principal> = (
  c: Context,
  scope: Scope | null,
) => P | Response | Promise<P | Response>;
