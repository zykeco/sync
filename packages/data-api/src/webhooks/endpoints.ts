import { randomBytes } from 'node:crypto';

import type { Collection } from '@zykeco/sync-protocol';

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
}

/** What `PATCH /v1/webhooks/{id}` takes, validated; absent fields stay as they are. */
export interface EndpointPatch {
  url?: string;
  description?: string | null;
  collections?: readonly Collection[] | null;
  events?: readonly WebhookEventType[] | null;
  includeRecords?: boolean;
  enabled?: boolean;
}

/** A list without duplicates, in a fixed order; `null` stays `null` (all). */
function normalizeList<T extends string>(list: readonly T[] | null | undefined): T[] | null {
  return list === null || list === undefined ? null : [...new Set(list)].sort();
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
 * collections or events changed, so the revision goes up and queued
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
    !sameList(next.events, normalizeList(current.events));
  if (configChanged) next.configRevision = current.configRevision + 1;
  return { next, configChanged };
}

/**
 * Whether a change needs `data:read` besides `webhooks:write` (plan 4.3): its
 * result sends records (`includeRecords`), and it creates the endpoint or
 * changes where or what is sent (the URL, collections, events,
 * `includeRecords`) or re-enables it. The description, disabling and every
 * change to a thin endpoint need only `webhooks:write`.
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
    p.events !== undefined ||
    p.includeRecords !== undefined ||
    p.enabled === true
  );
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
