import { randomBytes } from 'node:crypto';

import {
  accessOfGroups,
  allowsGroup,
  FULL_ACCESS,
  groupsInCollection,
  SHARING_GROUPS,
  SHARING_RULES,
  type Collection,
  type GroupAccess,
  type SharingGroup,
} from '@zykeco/sync-protocol';

import { accessOfScopes, type Scope } from '../scopes.js';
import type { WebhookEndpoint, WebhookEventType } from './model.js';

/** How long deliveries are also signed with the previous secret after a rotation. */
export const SECRET_ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;

/** A new endpoint id (`ep_` plus 12 random bytes, base64url). */
export function newEndpointId(): string {
  return `ep_${randomBytes(12).toString('base64url')}`;
}

/** What `POST /v1/webhooks` takes, validated. */
export interface NewEndpointInput {
  url: string;
  description?: string | null;
  collections?: readonly Collection[] | null;
  events?: readonly WebhookEventType[] | null;
  includeRecords?: boolean;
  groups?: readonly SharingGroup[] | null;
}

/** What `PATCH /v1/webhooks/{id}` takes, validated; absent fields stay as they are. */
export interface EndpointPatch {
  url?: string;
  description?: string | null;
  collections?: readonly Collection[] | null;
  events?: readonly WebhookEventType[] | null;
  includeRecords?: boolean;
  groups?: readonly SharingGroup[] | null;
  enabled?: boolean;
}

/** A list without duplicates, in a fixed order; `null` stays `null` (all). */
function normalizeList<T extends string>(list: readonly T[] | null | undefined): T[] | null {
  return list === null || list === undefined ? null : [...new Set(list)].sort();
}

/** Groups without duplicates, in `SHARING_GROUPS` order; `null` stays `null` (derived). */
function normalizeGroups(list: readonly SharingGroup[] | null | undefined): SharingGroup[] | null {
  if (list === null || list === undefined) return null;
  const set = new Set(list);
  return SHARING_GROUPS.filter((g) => set.has(g));
}

const sameList = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === b || (a !== null && b !== null && a.length === b.length && a.every((v, i) => v === b[i]));

export function newWebhookEndpoint(input: {
  id: string;
  fields: NewEndpointInput;
  secret: string;
  now: number;
}): WebhookEndpoint {
  const { fields, now } = input;
  return {
    id: input.id,
    url: fields.url,
    description: fields.description ?? null,
    collections: normalizeList(fields.collections),
    events: normalizeList(fields.events),
    includeRecords: fields.includeRecords ?? false,
    groups: normalizeGroups(fields.groups),
    enabled: true,
    disabledReason: null,
    configRevision: 1,
    secret: input.secret,
    previousSecret: null,
    previousValidUntil: null,
    createdAt: now,
    updatedAt: now,
    lastSuccessAt: null,
    lastFailureAt: null,
    failingSince: null,
  };
}

/**
 * The endpoint after a `PATCH`. `configChanged`: the URL, `includeRecords`,
 * collections, groups or events changed, so the revision goes up and queued
 * deliveries of the old configuration are never sent (see
 * `WebhookManagementStore.replaceEndpoint`). The description, enabling and
 * disabling keep the revision.
 *
 * Re-enabling clears the failure streak, so an endpoint the engine disabled
 * gets 5 days again instead of being disabled by its next failure.
 */
export function applyEndpointPatch(
  current: WebhookEndpoint,
  patch: EndpointPatch,
  now: number,
): { next: WebhookEndpoint; configChanged: boolean } {
  const next: WebhookEndpoint = { ...current, updatedAt: now };
  if (patch.url !== undefined) next.url = patch.url;
  if (patch.description !== undefined) next.description = patch.description;
  if (patch.collections !== undefined) next.collections = normalizeList(patch.collections);
  if (patch.events !== undefined) next.events = normalizeList(patch.events);
  if (patch.includeRecords !== undefined) next.includeRecords = patch.includeRecords;
  if (patch.groups !== undefined) next.groups = normalizeGroups(patch.groups);
  if (patch.enabled === true && !current.enabled) {
    next.enabled = true;
    next.disabledReason = null;
    next.failingSince = null;
  } else if (patch.enabled === false && current.enabled) {
    next.enabled = false;
    next.disabledReason = 'user';
  }
  const configChanged =
    next.url !== current.url ||
    next.includeRecords !== current.includeRecords ||
    !sameList(next.collections, normalizeList(current.collections)) ||
    !sameList(next.groups, normalizeGroups(current.groups)) ||
    !sameList(next.events, normalizeList(current.events));
  if (configChanged) next.configRevision = current.configRevision + 1;
  return { next, configChanged };
}

/**
 * Whether a change needs data scopes covering the endpoint's groups besides
 * `webhooks:write` (see {@link scopesCoverEndpoint}): its result sends
 * records (`includeRecords`), and it creates the endpoint or changes where or
 * what is sent (the URL, collections, groups, events, `includeRecords`) or
 * re-enables it. The description, disabling and every change to a thin
 * endpoint need only `webhooks:write`.
 *
 * The name is kept from when `data:read` was the only data scope.
 */
export function changeNeedsDataRead(
  next: WebhookEndpoint,
  change: { created: true } | { patch: EndpointPatch },
): boolean {
  if (!next.includeRecords) return false;
  if ('created' in change) return true;
  const p = change.patch;
  return (
    p.url !== undefined ||
    p.collections !== undefined ||
    p.groups !== undefined ||
    p.events !== undefined ||
    p.includeRecords !== undefined ||
    p.enabled === true
  );
}

const ALL_COLLECTIONS = Object.keys(SHARING_RULES.collections) as Collection[];

const isMetricCollection = (c: Collection) => 'byMetricKey' in SHARING_RULES.collections[c];

/**
 * The groups an endpoint's events may carry, in `SHARING_GROUPS` order: its
 * `groups`, or with `groups: null` every group of its collections (all
 * collections when those are `null`), the groups embedded in them included
 * (`stress` and `scores` for `sleep_sessions`).
 */
export function endpointGroups(
  endpoint: Pick<WebhookEndpoint, 'groups' | 'collections'>,
): SharingGroup[] {
  if (endpoint.groups !== null) return normalizeGroups(endpoint.groups)!;
  const set = new Set<SharingGroup>();
  for (const c of endpoint.collections ?? ALL_COLLECTIONS) {
    for (const g of groupsInCollection(c)) set.add(g);
  }
  return SHARING_GROUPS.filter((g) => set.has(g));
}

/**
 * What an endpoint's events may carry, before the user's manifest narrows it:
 * its explicit `groups` (and `basics`), or with `groups: null` everything (its
 * collections already narrow the rows), so a legacy endpoint is unchanged.
 * The change feed cursors in its events are bound to this access intersected
 * with the manifest, like a reader's (see `CursorState.access`).
 */
export function endpointAccess(endpoint: Pick<WebhookEndpoint, 'groups'>): GroupAccess {
  return endpoint.groups === null ? FULL_ACCESS : accessOfGroups(endpoint.groups);
}

/**
 * What a caller's scopes must cover to make or change a record-bearing
 * endpoint: its explicit `groups`, or with `groups: null` every group of its
 * collections, embedded groups included. Full access (`data:read`) where it
 * covers `daily_metrics` or `weekly_metrics` (or every collection) without
 * `groups`: those may hold metric keys of no group, which only full access
 * reads.
 */
export function endpointRequiredAccess(
  endpoint: Pick<WebhookEndpoint, 'groups' | 'collections'>,
): GroupAccess {
  if (endpoint.groups !== null) return accessOfGroups(endpoint.groups);
  if (endpoint.collections === null || endpoint.collections.some(isMetricCollection)) {
    return FULL_ACCESS;
  }
  return accessOfGroups(endpointGroups(endpoint));
}

/** Whether `have` lets a reader see everything `need` lets through. */
export function accessCovers(have: GroupAccess | null, need: GroupAccess): boolean {
  if (have === null) return false;
  if (have.all) return true;
  if (need.all) return false;
  return [...need.groups].every((g) => have.groups.has(g));
}

/**
 * Whether `scopes` may make or change an endpoint that sends records: they
 * cover every group its events may carry (`data:read` covers all).
 */
export function scopesCoverEndpoint(
  scopes: readonly Scope[],
  endpoint: Pick<WebhookEndpoint, 'groups' | 'collections'>,
): boolean {
  return accessCovers(accessOfScopes(scopes), endpointRequiredAccess(endpoint));
}

/**
 * Whether `access` lets a reader see a delivery body built for `groups`
 * (`WebhookDelivery.groups`): every one of them, or for `null` (a body that
 * needs full access) everything. A `null` access (no data scope) sees none.
 */
export function accessCoversGroups(
  access: GroupAccess | null,
  groups: readonly SharingGroup[] | null,
): boolean {
  if (access === null) return false;
  if (groups === null) return access.all;
  return groups.every((g) => allowsGroup(access, g));
}

/**
 * Whether `scopes` may see a delivery body built for `groups`: they hold a
 * data scope at all and allow every one of those groups; a body that needs
 * full access (`null`) only with `data:read`, never with group scopes, even
 * all of them.
 */
export function scopesCoverGroups(
  scopes: readonly Scope[],
  groups: readonly SharingGroup[] | null,
): boolean {
  return accessCoversGroups(accessOfScopes(scopes), groups);
}

/** The endpoint after `POST /v1/webhooks/{id}/rotate-secret`: the old secret stays valid for a day. */
export function rotateEndpointSecret(
  endpoint: WebhookEndpoint,
  secret: string,
  now: number,
): WebhookEndpoint {
  return {
    ...endpoint,
    secret,
    previousSecret: endpoint.secret,
    previousValidUntil: now + SECRET_ROTATION_OVERLAP_MS,
    updatedAt: now,
  };
}
