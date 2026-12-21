import type { Collection, SharingGroup, SharingManifest } from '@zykeco/sync-protocol';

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
 * - `sharing_changed`: the user changed what they share with the server.
 *   Withheld data was deleted from the store, and records of groups shared
 *   again arrive as the app sends them; events cannot tell the receiver which
 *   copies to drop.
 */
export const RESYNC_REASONS = [
  'visibility_changed',
  'deletions_pruned',
  'epoch_changed',
  'sharing_changed',
] as const;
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
  /**
   * The data groups the endpoint's events may carry, ids included; `null`:
   * every group of its `collections`, the groups embedded in them included
   * (see `endpointGroups`). A body is built for these groups intersected with
   * what the user shares, rows and fields.
   */
  groups: readonly SharingGroup[] | null;
  enabled: boolean;
  disabledReason: DisabledReason | null;
  /**
   * Goes up with every change of the URL, `includeRecords`, collections,
   * groups or events. A delivery is sent only under the revision it was built
   * for.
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
  /**
   * Whether the body holds records (health data), not only ids. Says nothing
   * about access: what a caller needs to see or retry a delivery follows
   * from {@link groups}.
   */
  holdsRecords: boolean;
  /**
   * What the body may contain, ids included:
   *
   * - groups, in `SHARING_GROUPS` order: the groups of its records and of
   *   the ids it names, and the embedded groups its records were built with;
   * - `null`: the body needs **full access**, because a row in it names no
   *   group (an unknown metric key, an integer id without a key). Only a
   *   caller with `data:read` sees or retries it, it is sent only while the
   *   user shares everything (`mode: 'all'`; a `custom` manifest never passes,
   *   even one listing every group known today), and a narrowing to any
   *   `custom` manifest purges its body;
   * - empty: an event without data (`data.wiped`, `data.resync_required`,
   *   `webhook.test`).
   *
   * The delivery log shows the body and the response excerpt only to a caller
   * whose scopes cover them, a manual retry of a delivery with data (not
   * empty) needs scopes covering them, and a sharing purge deletes a body
   * that names a group no longer shared. A server with delivery rows from
   * before this field reads them as `null` for `records.changed` (any row may
   * be in them) and as empty for every other event type (those carry no
   * data). Only `records.changed` deliveries are purged or refused by their
   * groups.
   */
  groups: readonly SharingGroup[] | null;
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

/** A page of an endpoint's delivery log, newest first. */
export interface DeliveryPage {
  deliveries: WebhookDelivery[];
  /** The position after the last one, for the next page; `null`: no more. */
  next: DeliveryPosition | null;
}

/** A position in the delivery log: newest first by `createdAt`, then `id` descending. */
export interface DeliveryPosition {
  createdAt: number;
  id: string;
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
   * filling the batch ahead of healthy endpoints. `webhook.test` deliveries
   * are the exception: a test (and its manual retry) also goes to a disabled
   * endpoint, to check it before re-enabling.
   */
  dueDeliveries(now: number, limit: number): Promise<WebhookDelivery[]>;
  getDelivery(id: string): Promise<WebhookDelivery | null>;
  /**
   * Writes an attempt's result to the delivery and the endpoint, only while
   * the delivery is still pending (a purge or a cancel in between wins).
   *
   * A server with a sharing fence (see `WebhookEngineDeps.sharingFenced`)
   * checks it in the same transaction and, while it is up, writes the result
   * without `responseExcerpt` (the receiver may echo what it got). The engine
   * checks the fence before the write too.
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
   * The sharing purge (Zyke Sync sharing plan, section 4.3 step 3), in one
   * transaction, after the store was cleaned for `manifest`:
   *
   * - for deliveries in every state: deletes the body of every delivery that
   *   holds records, and of every delivery whose `groups` name a group
   *   `manifest` does not share (thin bodies name records by id), and every
   *   response excerpt;
   * - cancels every pending `records.changed` delivery and moves each
   *   endpoint's cursor back to the lowest `cursorFrom` among those of the
   *   cursor's epoch (never forward), so their range is built again under the
   *   new policy. Pending `data.wiped`, `data.resync_required` and
   *   `webhook.test` deliveries carry no data and stay;
   * - inserts the given `data.resync_required` deliveries (see
   *   `buildSharingResyncDelivery`: one per endpoint, reason
   *   `sharing_changed`, its id derived from the endpoint and `revision`), each
   *   only if its id is not there yet.
   *
   * Idempotent while the server's sharing fence is up (no dispatch, so no
   * delivery is built in between): a rerun finds nothing pending to cancel and
   * queues nothing twice. Lift the fence in the same transaction where the
   * store can. Afterwards the server marks the owner for dispatch.
   *
   * Run it through the engine (`engine.purgeForSharing`), which holds the
   * owner's dispatch lock and send gate.
   */
  purgeForSharing(input: {
    revision: number;
    manifest: SharingManifest;
    deliveries: readonly NewDelivery[];
  }): Promise<void>;
  /**
   * Queues one delivery outside a dispatch (`webhook.test`), only while the
   * endpoint still has `delivery.endpointRevision`; answers false otherwise.
   */
  queueDelivery(delivery: NewDelivery): Promise<boolean>;
  /**
   * A manual retry, in one transaction: makes the delivery pending and due at
   * `now`, only while its body is kept, it is not cancelled and the endpoint
   * still has `expectedRevision`; answers false (and changes nothing)
   * otherwise. A pending delivery is brought forward. The attempt count is
   * kept, so a failed delivery gets one more attempt.
   */
  requeueDelivery(
    deliveryId: string,
    input: { expectedRevision: number; now: number },
  ): Promise<boolean>;
  /** One endpoint's delivery log, newest first, after `after` when given. */
  listDeliveries(
    endpointId: string,
    page: { limit: number; after?: DeliveryPosition | null },
  ): Promise<DeliveryPage>;
  /**
   * Retention: deletes the body and response excerpt of deliveries created
   * before `bodiesBefore`, and the rows created before `rowsBefore`. Pending
   * deliveries are never touched.
   */
  pruneDeliveries(cutoffs: { bodiesBefore: number; rowsBefore: number }): Promise<void>;
}

/**
 * The endpoint changes of the management API (`/v1/webhooks`), for a server
 * whose endpoints are managed through it (Zyke Cloud). A server configured
 * through its environment (self-hosted) has none, and the API answers
 * `405 managed_by_environment` to those writes.
 *
 * Every method is one transaction; the routes run each in the owner's send
 * gate (`engine.exclusive`).
 */
export interface WebhookManagementStore {
  /** Inserts an endpoint and its cursor (see `initialCursor`). */
  createEndpoint(endpoint: WebhookEndpoint, cursor: EndpointCursor): Promise<void>;
  /**
   * Replaces an endpoint with `next` (same id), only while it still has
   * `expectedRevision`; answers false otherwise.
   *
   * When `next.configRevision` is higher (the URL, `includeRecords`,
   * collections, groups or events changed; see `applyEndpointPatch`), in the same
   * transaction, every pending delivery of an older revision is:
   *
   * - `records.changed`: cancelled, its body and response excerpt deleted,
   *   and the cursor moved back to the lowest `cursorFrom` among those of the
   *   cursor's epoch (never forward; epoch and score visibility kept), so
   *   their range is built again under the new configuration. A body built
   *   for one URL or scope never goes to another. Collections whose events of
   *   that range were already delivered are sent again: at least once.
   * - `data.wiped` and `data.resync_required` (they carry no records):
   *   moved to the new revision while `next` still subscribes to their type,
   *   cancelled otherwise, so the signal is not lost.
   * - `webhook.test`: cancelled.
   */
  replaceEndpoint(next: WebhookEndpoint, expectedRevision: number): Promise<boolean>;
  /** Deletes an endpoint with its cursor and deliveries; answers false when there was none. */
  deleteEndpoint(id: string): Promise<boolean>;
}
