import type { Collection } from '@zykeco/sync-protocol';

/**
 * The webhook event types.
 *
 * - `records.changed`: records of one collection changed (sync writes or deletes).
 * - `data.wiped`: the user's synced data was wiped (turning sync off).
 * - `data.resync_required`: the receiver's copy can no longer be kept current
 *   through events (see {@link ResyncReason}); read everything again.
 * - `webhook.test`: sent on request, to check an endpoint.
 */
export const WEBHOOK_EVENT_TYPES = [
  'records.changed',
  'data.wiped',
  'data.resync_required',
  'webhook.test',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export function isWebhookEventType(value: unknown): value is WebhookEventType {
  return typeof value === 'string' && (WEBHOOK_EVENT_TYPES as readonly string[]).includes(value);
}

/**
 * Why a receiver must read everything again:
 *
 * - `visibility_changed`: the user hid or showed the Ready Score. Events
 *   before it were filtered by the other visibility: shown again, the score
 *   records skipped while hidden never arrive as events; hidden, copies the
 *   receiver already holds are not deleted (the records still exist).
 * - `deletions_pruned`: the endpoint fell behind the change feed's tombstone
 *   retention (it was disabled for long), so deletions it never received are
 *   gone.
 * - `epoch_changed`: the store was reset without the server's wipe purge
 *   (which sends `data.wiped` instead).
 */
export const RESYNC_REASONS = ['visibility_changed', 'deletions_pruned', 'epoch_changed'] as const;
export type ResyncReason = (typeof RESYNC_REASONS)[number];

/** Why an endpoint is disabled: `failing` is set by the delivery engine, the rest by the server. */
export type DisabledReason = 'failing' | 'user' | 'admin' | (string & {});

/** One webhook endpoint of the store's owner, as the delivery engine sees it. */
export interface WebhookEndpoint {
  id: string;
  url: string;
  description: string | null;
  /** The collections whose changes are sent; `null`: all. */
  collections: readonly Collection[] | null;
  /** The event types sent; `null`: all. `webhook.test` is always sent when asked for. */
  events: readonly WebhookEventType[] | null;
  /** Whether `records.changed` carries the records (up to 100 per event). */
  includeRecords: boolean;
  enabled: boolean;
  disabledReason: DisabledReason | null;
  /**
   * Goes up with every change of the URL, `includeRecords`, collections or
   * events. A delivery is sent only under the revision it was built for.
   */
  configRevision: number;
  secret: string;
  /** A rotated secret deliveries are still signed with, until {@link previousValidUntil}. */
  previousSecret: string | null;
  previousValidUntil: number | null;
  createdAt: number;
  updatedAt: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  /** The first failed attempt since the last success; `null` while healthy. */
  failingSince: number | null;
}

/**
 * Where an endpoint is in the change feed of the owner's store.
 *
 * - Created: the store's current `{ epoch, head }` (see `initialCursor`), so a
 *   new endpoint sends changes from its creation on, not the whole history.
 * - Reset by a wipe purge: `{ epoch: null, seq: 0, scoreHidden: null }`. The
 *   dispatcher takes the epoch it reads next and sends everything synced since
 *   the wipe.
 */
export interface EndpointCursor {
  epoch: number | null;
  /** The last change sequence turned into deliveries. */
  seq: number;
  /** The Ready Score visibility the cursor's events were filtered by; `null`: not yet known. */
  scoreHidden: boolean | null;
}

export const WIPE_RESET_CURSOR: EndpointCursor = { epoch: null, seq: 0, scoreHidden: null };

export type DeliveryStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled';

/** A delivery as the engine builds it, before the store adds its bookkeeping. */
export interface NewDelivery {
  /** The `webhook-id`; a retry sends the same id and body. */
  id: string;
  endpointId: string;
  /**
   * The store epoch the body was read from; `null` for events that carry no
   * store data (`data.wiped`, `webhook.test`). A delivery with an epoch is
   * sent only while the endpoint's cursor is in that epoch.
   */
  epoch: number | null;
  endpointRevision: number;
  eventType: WebhookEventType;
  /** The unsigned JSON body; signed anew at every attempt. */
  body: string;
  /** Whether the body holds records (health data): shown and retried only with `data:read`. */
  holdsRecords: boolean;
  /**
   * Whether the body names or holds a Ready Score record (built while the
   * score was shown). Such a delivery is cancelled, never sent, once the
   * score is hidden: the engine reads the visibility inside the send gate
   * right before the send, so the server must run the writes that may hide
   * the score (sync writes to `user_profile`) in the gate's exclusive section.
   */
  holdsScore: boolean;
  /** The change range of a `records.changed` delivery (`(cursorFrom, cursorTo]`). */
  cursorFrom: number | null;
  cursorTo: number | null;
  createdAt: number;
  /** When the first attempt is due. */
  nextAttemptAt: number;
}

export interface WebhookDelivery extends Omit<NewDelivery, 'body' | 'nextAttemptAt'> {
  /** `null` once purged (retention, a wipe or a configuration change). */
  body: string | null;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: number | null;
  lastAttemptAt: number | null;
  lastStatusCode: number | null;
  lastError: string | null;
  /** At most 4 KiB of the last response body; `null` once purged. */
  responseExcerpt: string | null;
  deliveredAt: number | null;
}

/** What one attempt changed, written by {@link WebhookStore.recordAttempt} in one transaction. */
export interface AttemptRecord {
  delivery: Pick<
    WebhookDelivery,
    | 'status'
    | 'attempts'
    | 'nextAttemptAt'
    | 'lastAttemptAt'
    | 'lastStatusCode'
    | 'lastError'
    | 'responseExcerpt'
    | 'deliveredAt'
  >;
  endpoint: Partial<
    Pick<
      WebhookEndpoint,
      'lastSuccessAt' | 'lastFailureAt' | 'failingSince' | 'enabled' | 'disabledReason'
    >
  >;
}

export interface CommitDispatchInput {
  endpointId: string;
  /** The revision the deliveries were built under. */
  expectedRevision: number;
  /** The cursor the feed was read from; `null`: the endpoint has none yet. */
  expectedCursor: EndpointCursor | null;
  deliveries: readonly NewDelivery[];
  cursor: EndpointCursor;
}

/**
 * Webhook state of one owner (a user on Zyke Cloud, the single owner on a
 * self-hosted server). The engine never sees user ids: the server hands it the
 * store of the owner it dispatches for.
 *
 * Every method is one transaction. Endpoint secrets never leave the store
 * other than through {@link getEndpoint} and {@link listEndpoints}, for
 * signing.
 */
export interface WebhookStore {
  listEndpoints(): Promise<WebhookEndpoint[]>;
  getEndpoint(id: string): Promise<WebhookEndpoint | null>;
  getCursor(endpointId: string): Promise<EndpointCursor | null>;
  /**
   * Inserts the deliveries and moves the cursor, in one transaction, only if
   * the endpoint still has `expectedRevision` and the cursor still equals
   * `expectedCursor`; answers false (and changes nothing) otherwise. That
   * compare-and-swap keeps a configuration change or a wipe purge between the
   * feed read and the commit from being overwritten.
   */
  commitDispatch(input: CommitDispatchInput): Promise<boolean>;
  /**
   * Pending deliveries due at `now`, oldest first, leaving out those of
   * disabled endpoints: they cannot move, and selecting them would keep
   * filling the batch ahead of healthy endpoints.
   */
  dueDeliveries(now: number, limit: number): Promise<WebhookDelivery[]>;
  getDelivery(id: string): Promise<WebhookDelivery | null>;
  /**
   * Writes an attempt's result to the delivery and the endpoint, only while
   * the delivery is still pending (a purge or a cancel in between wins).
   */
  recordAttempt(deliveryId: string, record: AttemptRecord): Promise<void>;
  /**
   * Cancels a pending delivery the engine refuses to send (another revision,
   * epoch or score visibility) and deletes its body and response excerpt: a
   * cancelled delivery is never sent again, so nothing is kept to send.
   */
  cancelDelivery(deliveryId: string, reason: string): Promise<void>;
  /**
   * The wipe purge (plan section 6.3), in one transaction: cancels every
   * pending delivery, deletes every body and response excerpt, resets every
   * cursor to {@link WIPE_RESET_CURSOR}, inserts the given `data.wiped`
   * deliveries (see `buildDataWipedDelivery`) and records `wipeId` as applied.
   *
   * Applying the same `wipeId` again is a no-op, however long ago it was
   * applied: recovery may run a purge again after dispatch has resumed, and
   * repeating its effects would cancel deliveries of the new epoch and replay
   * changes already sent. The record of applied wipes is kept apart from the
   * delivery rows, so retention cannot erase it.
   *
   * Run it through the owner's send gate (`engine.exclusive`), so it waits
   * for an attempt in flight and none starts before it has committed.
   */
  purgeForWipe(input: { wipeId: string; deliveries: readonly NewDelivery[] }): Promise<void>;
  /**
   * Retention: deletes the body and response excerpt of deliveries created
   * before `bodiesBefore`, and the rows created before `rowsBefore`. Pending
   * deliveries are never touched.
   */
  pruneDeliveries(cutoffs: { bodiesBefore: number; rowsBefore: number }): Promise<void>;
}
