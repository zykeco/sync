import {
  accessibleGroups,
  accessOfManifest,
  allowsGroup,
  applySharing,
  COLLECTIONS,
  FULL_ACCESS,
  groupsInCollection,
  intersectAccess,
  isCollection,
  SHARING_GROUPS,
  SHARING_RULES,
  sharedGroups,
  type Collection,
  type CollectionRule,
  type GroupAccess,
  type SharingGroup,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import {
  collectionGroup,
  metricKeyGroupSql,
  metricKeySql,
  sharingRowCondition,
  type SharingColumns,
} from '@zykeco/server-core';

import { ApiError } from '../errors.js';
import { accessOfScopes, scopeOfGroup, type Scope } from '../scopes.js';
import { frag, type Frag } from '../sql.js';
import type { RecordRow } from './records.js';

/**
 * Data sharing in the read layer. A request reads under one **effective
 * access**: the groups the user shares (the server's stored manifest)
 * intersected with the groups the credential's scopes grant. Every read path
 * applies it twice:
 *
 * - **rows**: a SQL condition next to the hidden score condition decides which
 *   records are read, so pages, cursors and counts stay honest;
 * - **fields**: every returned record goes through `applySharing`, which sets
 *   withheld embedded fields (and a withheld attachment) to null.
 */

/** What one request may read, and why not the rest. */
export interface ReadAccess {
  /** The user's manifest as the server stores it. */
  manifest: SharingManifest;
  /** What the manifest shares. */
  shared: GroupAccess;
  /** What the credential's scopes grant. */
  granted: GroupAccess;
  /** `shared ∩ granted`: what this request reads. */
  effective: GroupAccess;
}

/** Everything shared, everything granted: the access of a reader before sharing existed. */
export const FULL_READ_ACCESS: ReadAccess = Object.freeze({
  manifest: { v: 1, mode: 'all' } as SharingManifest,
  shared: FULL_ACCESS,
  granted: FULL_ACCESS,
  effective: FULL_ACCESS,
});

/** The access of a request, or `null` when the scopes hold no data scope at all. */
export function readAccessOf(
  manifest: SharingManifest,
  scopes: readonly Scope[],
): ReadAccess | null {
  const granted = accessOfScopes(scopes);
  if (!granted) return null;
  const shared = accessOfManifest(manifest);
  return { manifest, shared, granted, effective: intersectAccess(shared, granted) };
}

const collectionRule = (collection: string): CollectionRule | undefined =>
  (SHARING_RULES.collections as Record<string, CollectionRule | undefined>)[collection];

/**
 * Refuses a read of a whole group the reader may not see: `403 not_shared`
 * when the user does not share it, `403 insufficient_scope` when it is shared
 * but the credential's scopes do not grant it.
 */
export function assertGroupReadable(group: SharingGroup, access: ReadAccess): void {
  if (!allowsGroup(access.shared, group)) {
    throw new ApiError(403, 'not_shared', `the user does not share ${group} data`, { group });
  }
  if (!allowsGroup(access.granted, group)) {
    const scope = group === 'basics' ? 'data:read' : scopeOfGroup(group);
    throw new ApiError(
      403,
      'insufficient_scope',
      `reading ${group} data needs ${scope} or data:read`,
      { group },
    );
  }
}

/**
 * The same check for a reader that knows only its effective access (an MCP
 * connection): one code, `403 not_shared`, for "not shared or not granted".
 */
export function assertGroupAccessible(group: SharingGroup, access: GroupAccess): void {
  if (!allowsGroup(access, group)) {
    throw new ApiError(
      403,
      'not_shared',
      `${group} data is not available to this connection: the user does not share it, or this connection was not granted it`,
      { group },
    );
  }
}

/** Refuses a whole-group collection the reader may not see; metric collections are filtered instead. */
export function assertCollectionReadable(collection: string, access: ReadAccess): void {
  const group = collectionGroup(collection);
  if (group !== null) assertGroupReadable(group, access);
}

/**
 * The row condition for reads of one collection, or `undefined` when `access`
 * keeps every record of it. Whole-group collections need no per-row test (the
 * condition is constant); metric collections test each record's key.
 */
export function collectionCondition(
  collection: string,
  access: GroupAccess,
  cols: SharingColumns = {},
): Frag | undefined {
  if (access.all) return undefined;
  const rule = collectionRule(collection);
  if (!rule) return frag('0');
  if ('group' in rule) return allowsGroup(access, rule.group) ? undefined : frag('0');
  const groups = accessibleGroups(access);
  return frag(
    `coalesce(${metricKeyGroupSql(metricKeySql(cols))} IN (${groups.map((g) => `'${g}'`).join(', ')}), 0)`,
  );
}

/** The row condition for reads across collections (the change feed, the counts), or `undefined`. */
export function rowCondition(access: GroupAccess, cols: SharingColumns = {}): Frag | undefined {
  const condition = sharingRowCondition(access, cols);
  return condition ? frag(condition.sql, ...condition.args) : undefined;
}

/** A record as the reader may see it (withheld fields and attachment set to null), or `null` when withheld whole. */
export function projectRecord(row: RecordRow, access: GroupAccess): RecordRow | null {
  if (access.all) return row;
  return applySharing(row.collection, row.id, row, access);
}

/** A payload as the reader may see it; `null` when the record is withheld whole. */
export function projectPayload(
  collection: string,
  id: number | string,
  payload: unknown,
  access: GroupAccess,
): unknown {
  if (access.all) return payload;
  const shared = applySharing(collection, id, { payload }, access);
  return shared === null ? null : shared.payload;
}

/** The groups whose data records of `collections` can carry (whole or embedded) that `access` withholds. */
export function withheldGroups(
  collections: readonly Collection[],
  access: GroupAccess,
): SharingGroup[] {
  if (access.all) return [];
  const groups = new Set(collections.flatMap((c) => groupsInCollection(c)));
  return SHARING_GROUPS.filter((g) => groups.has(g) && !allowsGroup(access, g));
}

/** `{ meta: { withheld } }` when something is withheld, `{}` otherwise (answers stay as before sharing). */
export function withheldMeta(
  collections: readonly Collection[],
  access: GroupAccess,
): { meta?: { withheld: SharingGroup[] } } {
  const withheld = withheldGroups(collections, access);
  return withheld.length > 0 ? { meta: { withheld } } : {};
}

/** The payload fields of `collection` that `access` withholds. */
export function withheldFields(collection: string, access: GroupAccess): ReadonlySet<string> {
  if (access.all) return new Set();
  const out = new Set<string>();
  for (const part of collectionRule(collection)?.embedded ?? []) {
    if (!allowsGroup(access, part.group)) for (const f of part.fields) out.add(f);
  }
  return out;
}

/**
 * The collections a reader with `access` may read at all: a whole-group
 * collection when its group is accessible, a metric collection when at least
 * one of its key groups is. For the `collection` enum of a `query_collection`
 * tool's input schema.
 */
export function readableCollections(access: GroupAccess): Collection[] {
  if (access.all) return [...COLLECTIONS];
  return COLLECTIONS.filter((c) => {
    const group = collectionGroup(c);
    if (group !== null) return allowsGroup(access, group);
    return groupsInCollection(c).some((g) => allowsGroup(access, g));
  });
}

/** Whether `name` is a collection the reader may read (see {@link readableCollections}). */
export function isReadableCollection(name: string, access: GroupAccess): name is Collection {
  return isCollection(name) && readableCollections(access).includes(name);
}

/**
 * A short fingerprint of an access, bound into cursors: a cursor continues only
 * the view it was issued for. `*` is full access.
 */
export function accessFingerprint(access: GroupAccess): string {
  return access.all ? '*' : accessibleGroups(access).join('.');
}

/** The groups a manifest shares that `access` lets the reader see. */
export function summarizeAccess(
  manifest: SharingManifest,
  access: GroupAccess,
): {
  mode: 'all' | 'custom';
  groups: { id: SharingGroup; shared: boolean; accessible: boolean }[];
} {
  const shared = new Set(sharedGroups(manifest));
  return {
    mode: manifest.mode,
    groups: SHARING_GROUPS.map((id) => ({
      id,
      shared: shared.has(id),
      accessible: shared.has(id) && allowsGroup(access, id),
    })),
  };
}
