import { isDataScope, isScope, SCOPES, scopeOfGroup, type Scope } from '@zykeco/data-api';
import { OPTIONAL_SHARING_GROUPS, sharedGroups, type SharingManifest } from '@zykeco/sync-protocol';

/**
 * The scopes of an MCP connection on the self-hosted server. There is no
 * grant table: the groups the owner approves on the consent page travel in
 * the signed access and refresh tokens (a refresh keeps them). A token
 * without scopes (issued before scopes existed, or by `client_credentials`
 * with the read secret) reads everything. Editing a connection's groups means
 * connecting it again.
 */

type OptionalGroup = (typeof OPTIONAL_SHARING_GROUPS)[number];

/** The scopes an MCP client may request: every data scope. */
export const MCP_SCOPES_SUPPORTED: readonly Scope[] = SCOPES.filter(isDataScope);

/**
 * Canonical data scopes: `['data:read']` when it is present, else the group
 * scopes in group order, without duplicates.
 */
export function normalizeScopes(scopes: readonly Scope[]): Scope[] {
  if (scopes.includes('data:read')) return ['data:read'];
  const held = new Set(scopes);
  return OPTIONAL_SHARING_GROUPS.map(scopeOfGroup).filter((s) => held.has(s));
}

/**
 * A space separated scope list (OAuth `scope`, a token's scope claim) as data
 * scopes, or null when it is empty or names anything else.
 */
export function parseScopeParam(scope: string): Scope[] | null {
  const tokens = scope.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  if (!tokens.every((t) => isScope(t) && isDataScope(t))) return null;
  return normalizeScopes(tokens as Scope[]);
}

/** The OAuth `scope` value of a connection; null (full access) is `data:read`. */
export function scopeParamOf(scopes: readonly Scope[] | null): string {
  return (scopes ?? ['data:read']).join(' ');
}

/** One group of the consent page. */
export interface ConsentGroupOption {
  id: OptionalGroup;
  /** Shared by the stored policy; an unshared group is shown disabled. */
  shared: boolean;
  checked: boolean;
}

/**
 * The consent page's groups: every optional group, shared ones selectable.
 * Pre-checked: the shared groups the client's requested `scope` names when it
 * parses into data scopes (`data:read` names every group), otherwise every
 * shared group.
 */
export function consentGroups(
  manifest: SharingManifest,
  requestedScope: string,
): ConsentGroupOption[] {
  const shared = new Set<string>(sharedGroups(manifest));
  const requested = parseScopeParam(requestedScope);
  const wanted = (g: OptionalGroup) =>
    requested === null || requested.includes('data:read') || requested.includes(scopeOfGroup(g));
  return OPTIONAL_SHARING_GROUPS.map((id) => ({
    id,
    shared: shared.has(id),
    checked: shared.has(id) && wanted(id),
  }));
}

/**
 * The scopes a connection gets from the groups the owner checked:
 * `['data:read']` when every group is checked (groups added later are
 * included too, the page says so), else one `data:read:<group>` per checked
 * group. Only groups the stored policy shares count; null when none is left.
 */
export function approvedScopes(
  manifest: SharingManifest,
  checked: readonly string[],
): Scope[] | null {
  const shared = new Set<string>(sharedGroups(manifest));
  const groups = OPTIONAL_SHARING_GROUPS.filter((g) => shared.has(g) && checked.includes(g));
  if (groups.length === 0) return null;
  return groups.length === OPTIONAL_SHARING_GROUPS.length
    ? ['data:read']
    : groups.map(scopeOfGroup);
}
