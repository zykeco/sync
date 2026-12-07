import { randomBytes } from 'node:crypto';

import { isReadyScoreMetricKey } from '@zykeco/sync-protocol';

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
}

const METRIC_COLLECTIONS = new Set(['daily_metrics', 'weekly_metrics']);

/**
 * Whether a change row names or carries a Ready Score record: a text id that
 * starts with a score key (`ready_score_7d:2026-12-01`), or a payload whose
 * `metricKey` is one.
 */
function namesScore(row: SqlRow): boolean {
  if (!METRIC_COLLECTIONS.has(String(row.collection))) return false;
  const id = row.id;
  if (typeof id === 'string' && isReadyScoreMetricKey(id.split(':', 1)[0])) return true;
  const payload = parseJsonColumn(row.payload) as { metricKey?: unknown } | null;
  return (
    payload !== null && typeof payload === 'object' && isReadyScoreMetricKey(payload.metricKey)
  );
}

/**
 * The `records.changed` deliveries of one dispatch: one event per collection,
 * split at {@link MAX_IDS_PER_EVENT} ids, each naming its ids and the change
 * feed range as `/v1/data/changes` cursors. Thin by default: records travel
 * only for an `includeRecords` endpoint, at most {@link MAX_RECORDS_PER_EVENT}
 * per event, with `recordsTruncated` beyond that. The rows come from the
 * score-filtered feed, so a hidden score is never in an event.
 */
export function buildChangeDeliveries(input: ChangeEventsInput): NewDelivery[] {
  const { endpoint, state, now } = input;
  if (!endpointWants(endpoint, 'records.changed')) return [];
  const newId = input.newId ?? newDeliveryId;
  const byCollection = new Map<string, SqlRow[]>();
  for (const row of input.rows) {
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
        data.records = upserts.slice(0, MAX_RECORDS_PER_EVENT).map((r) => rawRecord(recordOf(r)));
        data.recordsTruncated = upserts.length > MAX_RECORDS_PER_EVENT;
      }
      out.push({
        id: newId(),
        endpointId: endpoint.id,
        epoch: state.epoch,
        endpointRevision: endpoint.configRevision,
        eventType: 'records.changed',
        body: envelope('records.changed', now, data),
        holdsRecords: endpoint.includeRecords && upserts.length > 0,
        holdsScore: chunk.some(namesScore),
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
    cursorFrom: null,
    cursorTo: null,
    createdAt: input.now,
    nextAttemptAt: input.now,
  };
}
