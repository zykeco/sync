import { randomBytes } from 'node:crypto';

import {
  allowsGroup,
  applySharing,
  FULL_ACCESS,
  groupOfRecord,
  isReadyScoreMetricKey,
  SHARING_GROUPS,
  SHARING_RULES,
  type CollectionRule,
  type GroupAccess,
  type SharingGroup,
} from '@zykeco/sync-protocol';

import { encodeFeedCursor, type CursorState } from '../cursor.js';
import { rawRecord, recordOf } from '../read/records.js';
import { idOf, parseJsonColumn, type SqlRow } from '../sql.js';
import type { NewDelivery, ResyncReason, WebhookEndpoint, WebhookEventType } from './model.js';

/** Ids per `records.changed` event; a larger change is split into several events. */
export const MAX_IDS_PER_EVENT = 500;
/** Records per `records.changed` event of an `includeRecords` endpoint; more sets `recordsTruncated`. */
export const MAX_RECORDS_PER_EVENT = 100;

/** The Standard Webhooks envelope. `timestamp` is when the event was built (ISO 8601). */
export interface WebhookEvent<T extends WebhookEventType = WebhookEventType> {
  type: T;
  timestamp: string;
  data: Record<string, unknown>;
}

/** A new delivery id, the `webhook-id` (`msg_` plus 16 random bytes, base64url). */
export function newDeliveryId(): string {
  return `msg_${randomBytes(16).toString('base64url')}`;
}

function envelope(type: WebhookEventType, now: number, data: Record<string, unknown>): string {
  return JSON.stringify({ type, timestamp: new Date(now).toISOString(), data });
}

/** Whether an endpoint subscribes to an event type (`webhook.test` is always sent when asked for). */
export function endpointWants(endpoint: WebhookEndpoint, type: WebhookEventType): boolean {
  return type === 'webhook.test' || endpoint.events === null || endpoint.events.includes(type);
}

export interface ChangeEventsInput {
  endpoint: WebhookEndpoint;
  /** Change feed rows in `change_seq` order (with payloads for an `includeRecords` endpoint). */
  rows: readonly SqlRow[];
  /** The snapshot the rows were read from. */
  state: CursorState;
  /** The cursor range `(from, to]` the rows cover. */
  from: number;
  to: number;
  now: number;
  newId?: () => string;
  /**
   * What the events may carry: the endpoint's groups intersected with what
   * the user shares (`endpointAccess` and `accessOfManifest`). Rows of other
   * groups are left out, ids included, and records lose the embedded fields
   * of other groups. Default: everything.
   */
  access?: GroupAccess;
}

const METRIC_COLLECTIONS = new Set(['daily_metrics', 'weekly_metrics']);

/**
 * The metric key the change feed read for a row (`metric_key`): a metric
 * record's effective key, read with or without its payload, or the key a
 * tombstone kept; `''` when the row named none, `null` when the feed has none
 * (another collection, a tombstone written before the change feed kept keys).
 */
function keptMetricKey(row: SqlRow): string | null {
  return typeof row.metric_key === 'string' ? row.metric_key : null;
}

/**
 * Whether a change row names or carries a Ready Score record: its metric key
 * as the change feed read it (an old app's integer id names none), a text id
 * that starts with a score key (`ready_score_7d:2026-12-01`), or a payload
 * whose `metricKey` is one.
 */
function namesScore(row: SqlRow): boolean {
  if (!METRIC_COLLECTIONS.has(String(row.collection))) return false;
  if (isReadyScoreMetricKey(keptMetricKey(row))) return true;
  const id = row.id;
  if (typeof id === 'string' && isReadyScoreMetricKey(id.split(':', 1)[0])) return true;
  const payload = parseJsonColumn(row.payload) as { metricKey?: unknown } | null;
  return (
    payload !== null && typeof payload === 'object' && isReadyScoreMetricKey(payload.metricKey)
  );
}

/**
 * The group a change row belongs to, or `null` for none: by its metric key as
 * the change feed read it (an upsert's effective key, with or without its
 * payload, or the key a deletion's tombstone kept; `''` when the row named
 * none), else by its payload when read and its id. The last covers other
 * collections and a tombstone written before the change feed kept keys (see
 * `tombstoneSharing` of the change feed: such a deletion of an integer id
 * reaches only full access).
 */
function rowGroup(row: SqlRow): SharingGroup | null {
  const collection = String(row.collection);
  const id = idOf(row.id);
  const kept = keptMetricKey(row);
  if (kept !== null) return groupOfRecord(collection, id, { metricKey: kept });
  return groupOfRecord(collection, id, parseJsonColumn(row.payload));
}

/**
 * The groups a chunk of one collection may show: the groups of its rows (by
 * payload, kept key or id) and, for a body with records, the embedded groups
 * `access` kept. `null` when a row names none (an unknown metric key, an
 * integer id without a key): such a row is shown only to full access, so the
 * whole body needs it, not merely every group known today.
 */
function chunkGroups(
  collection: string,
  rows: readonly SqlRow[],
  withRecords: boolean,
  access: GroupAccess,
): SharingGroup[] | null {
  const set = new Set<SharingGroup>();
  for (const row of rows) {
    const group = rowGroup(row);
    if (group === null) return null;
    set.add(group);
  }
  if (withRecords) {
    const rule = (SHARING_RULES.collections as Record<string, CollectionRule | undefined>)[
      collection
    ];
    // Webhook bodies never carry attachments: a rule of an attachment alone adds nothing.
    for (const part of rule?.embedded ?? []) {
      if (part.fields.length > 0 && allowsGroup(access, part.group)) set.add(part.group);
    }
  }
  return SHARING_GROUPS.filter((g) => set.has(g));
}

/**
 * The `records.changed` deliveries of one dispatch: one event per collection,
 * split at {@link MAX_IDS_PER_EVENT} ids, each naming its ids and the change
 * feed range as `/v1/data/changes` cursors. Thin by default: records travel
 * only for an `includeRecords` endpoint, at most {@link MAX_RECORDS_PER_EVENT}
 * per event, with `recordsTruncated` beyond that. The rows come from the
 * score-filtered feed, so a hidden score is never in an event.
 *
 * Sharing: rows `input.access` withholds are left out (ids too, so a
 * deletion of a withheld record is not named), a collection left without
 * rows sends no event, and every record goes through `applySharing`. The
 * cursor range still covers the rows left out.
 */
export function buildChangeDeliveries(input: ChangeEventsInput): NewDelivery[] {
  const { endpoint, state, now } = input;
  if (!endpointWants(endpoint, 'records.changed')) return [];
  const newId = input.newId ?? newDeliveryId;
  const access = input.access ?? FULL_ACCESS;
  const byCollection = new Map<string, SqlRow[]>();
  for (const row of input.rows) {
    if (!allowsGroup(access, rowGroup(row))) continue;
    const name = String(row.collection);
    const list = byCollection.get(name);
    if (list) list.push(row);
    else byCollection.set(name, [row]);
  }
  const cursor = {
    from: encodeFeedCursor(state, input.from),
    to: encodeFeedCursor(state, input.to),
  };
  const out: NewDelivery[] = [];
  for (const [collection, rows] of byCollection) {
    for (let i = 0; i < rows.length; i += MAX_IDS_PER_EVENT) {
      const chunk = rows.slice(i, i + MAX_IDS_PER_EVENT);
      const upserts = chunk.filter((r) => r.op !== 'delete');
      const data: Record<string, unknown> = {
        collection,
        upserted: upserts.map((r) => idOf(r.id)),
        deleted: chunk.filter((r) => r.op === 'delete').map((r) => idOf(r.id)),
        cursor,
      };
      if (endpoint.includeRecords) {
        data.records = upserts.slice(0, MAX_RECORDS_PER_EVENT).map((r) => {
          const record = recordOf(r);
          // Never null here: the row's own group passed above.
          return rawRecord(applySharing(collection, record.id, record, access) ?? record);
        });
        data.recordsTruncated = upserts.length > MAX_RECORDS_PER_EVENT;
      }
      const holdsRecords = endpoint.includeRecords && upserts.length > 0;
      out.push({
        id: newId(),
        endpointId: endpoint.id,
        epoch: state.epoch,
        endpointRevision: endpoint.configRevision,
        eventType: 'records.changed',
        body: envelope('records.changed', now, data),
        holdsRecords,
        holdsScore: chunk.some(namesScore),
        groups: chunkGroups(collection, chunk, holdsRecords, access),
        // The whole dispatch range, not the chunk's: a configuration change
        // rewinds the cursor to the lowest `cursorFrom` of the deliveries it
        // cancels, and the range must then cover every collection again.
        cursorFrom: input.from,
        cursorTo: input.to,
        createdAt: now,
        nextAttemptAt: now,
      });
    }
  }
  return out;
}

/**
 * A `data.resync_required` delivery: the receiver reads everything again
 * through `/v1/data` (the change feed from the start). Carries no data.
 */
export function buildResyncDelivery(input: {
  endpoint: WebhookEndpoint;
  reason: ResyncReason;
  epoch: number;
  cursor: number;
  now: number;
  newId?: () => string;
}): NewDelivery | null {
  if (!endpointWants(input.endpoint, 'data.resync_required')) return null;
  return {
    id: (input.newId ?? newDeliveryId)(),
    endpointId: input.endpoint.id,
    epoch: input.epoch,
    endpointRevision: input.endpoint.configRevision,
    eventType: 'data.resync_required',
    body: envelope('data.resync_required', input.now, { reason: input.reason }),
    holdsRecords: false,
    holdsScore: false,
    groups: [],
    cursorFrom: input.cursor,
    cursorTo: input.cursor,
    createdAt: input.now,
    nextAttemptAt: input.now,
  };
}

/**
 * The `data.wiped` delivery of a wipe purge. Its id derives from the endpoint
 * and the wipe (`wiped_<endpointId>_<wipeId>`), so a purge that runs again
 * never queues it twice. It carries no store data, so no epoch: it is sent
 * whatever the store holds by then.
 */
export function buildDataWipedDelivery(input: {
  endpoint: WebhookEndpoint;
  wipeId: string;
  now: number;
}): NewDelivery | null {
  if (!endpointWants(input.endpoint, 'data.wiped')) return null;
  return {
    id: `wiped_${input.endpoint.id}_${input.wipeId}`,
    endpointId: input.endpoint.id,
    epoch: null,
    endpointRevision: input.endpoint.configRevision,
    eventType: 'data.wiped',
    body: envelope('data.wiped', input.now, { wipeId: input.wipeId }),
    holdsRecords: false,
    holdsScore: false,
    groups: [],
    cursorFrom: null,
    cursorTo: null,
    createdAt: input.now,
    nextAttemptAt: input.now,
  };
}

/**
 * The `data.resync_required` delivery (reason `sharing_changed`) of a sharing
 * purge. Its id derives from the endpoint and the policy revision
 * (`resync_sharing_<endpointId>_<revision>`), so a purge that runs again never
 * queues it twice. It carries no store data, so no epoch: it is sent whatever
 * the store holds by then.
 */
export function buildSharingResyncDelivery(input: {
  endpoint: WebhookEndpoint;
  revision: number;
  now: number;
}): NewDelivery | null {
  if (!endpointWants(input.endpoint, 'data.resync_required')) return null;
  return {
    id: `resync_sharing_${input.endpoint.id}_${input.revision}`,
    endpointId: input.endpoint.id,
    epoch: null,
    endpointRevision: input.endpoint.configRevision,
    eventType: 'data.resync_required',
    body: envelope('data.resync_required', input.now, { reason: 'sharing_changed' }),
    holdsRecords: false,
    holdsScore: false,
    groups: [],
    cursorFrom: null,
    cursorTo: null,
    createdAt: input.now,
    nextAttemptAt: input.now,
  };
}

/** A `webhook.test` delivery (`POST /v1/webhooks/{id}/test`). */
export function buildTestDelivery(input: {
  endpoint: WebhookEndpoint;
  now: number;
  newId?: () => string;
}): NewDelivery {
  return {
    id: (input.newId ?? newDeliveryId)(),
    endpointId: input.endpoint.id,
    epoch: null,
    endpointRevision: input.endpoint.configRevision,
    eventType: 'webhook.test',
    body: envelope('webhook.test', input.now, { endpointId: input.endpoint.id }),
    holdsRecords: false,
    holdsScore: false,
    groups: [],
    cursorFrom: null,
    cursorTo: null,
    createdAt: input.now,
    nextAttemptAt: input.now,
  };
}
