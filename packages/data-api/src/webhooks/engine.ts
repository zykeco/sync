import { changesQuery } from '../read/changes.js';
import { readSnapshot } from '../read/context.js';
import { numberOf, type SqlClient, type SqlRow } from '../sql.js';
import { buildChangeDeliveries, buildResyncDelivery, newDeliveryId } from './events.js';
import type {
  AttemptRecord,
  EndpointCursor,
  NewDelivery,
  ResyncReason,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookStore,
} from './model.js';
import { webhookHeaders } from './signing.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * When each attempt is due: the first at once, then after each failure the
 * next delay (5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h; about 27 hours in
 * all). After the last failed attempt the delivery is `failed`.
 */
export const DELIVERY_SCHEDULE_MS: readonly number[] = [
  0,
  5 * SECOND,
  5 * MINUTE,
  30 * MINUTE,
  2 * HOUR,
  5 * HOUR,
  10 * HOUR,
  10 * HOUR,
];
/** An endpoint whose attempts all failed for this long is disabled (`failing`). */
export const AUTO_DISABLE_AFTER_MS = 5 * DAY;
/** The most of a response body kept for the delivery log. */
export const RESPONSE_EXCERPT_BYTES = 4096;
export const DEFAULT_DELIVERY_TIMEOUT_MS = 10 * SECOND;
/** Change feed rows one endpoint turns into deliveries per dispatch; a backlog drains over several. */
export const DEFAULT_ROWS_PER_DISPATCH = 5000;

export interface WebhookEngineDeps {
  /** The webhook state of the owner this engine dispatches for. */
  store: WebhookStore;
  /** The owner's records store (the change feed is read from it). */
  openRecords: () => SqlClient | Promise<SqlClient>;
  fetch?: typeof fetch;
  /** The clock (UTC ms); every time the engine writes comes from it. */
  now?: () => number;
  /** For the whole attempt, reading the response included. */
  timeoutMs?: number;
  rowsPerDispatch?: number;
  /**
   * Checked right before every attempt; throw to refuse the target (the
   * backend's SSRF guard). A refusal counts as a failed attempt.
   */
  validateTarget?: (url: string) => void | Promise<void>;
  /**
   * While it answers true, nothing is sent and no attempt is used up (the
   * backend's termination gate holds a blocked user's events).
   */
  hold?: () => boolean | Promise<boolean>;
  /** Called after the engine disabled an endpoint (the backend sends a mail). */
  onEndpointDisabled?: (endpoint: WebhookEndpoint) => void | Promise<void>;
  newId?: () => string;
}

export interface DispatchResult {
  endpointId: string;
  /** `committed`: deliveries or a cursor move were written; `conflict`: the CAS lost (retried next tick). */
  outcome: 'committed' | 'idle' | 'conflict' | 'error';
  deliveries: number;
  /** More feed rows are waiting than one dispatch takes. */
  hasMore: boolean;
  error?: unknown;
}

export type AttemptResult =
  | { outcome: 'succeeded' | 'failed' | 'retrying'; delivery: WebhookDelivery }
  /** Not sent and no attempt used: the endpoint is disabled or the server holds its events. */
  | { outcome: 'held'; delivery: WebhookDelivery }
  /** Refused for good and cancelled: another revision or epoch, a purged body, a deleted endpoint. */
  | { outcome: 'cancelled'; reason: string; delivery: WebhookDelivery | null }
  /** Nothing to do: no such delivery, or it is no longer pending. */
  | { outcome: 'skipped'; delivery: WebhookDelivery | null };

const sameCursor = (a: EndpointCursor, b: EndpointCursor) =>
  a.epoch === b.epoch && a.seq === b.seq && a.scoreHidden === b.scoreHidden;

/** The cursor of a new endpoint: the store's current position, so history is not replayed. */
export async function initialCursor(records: SqlClient): Promise<EndpointCursor> {
  const { ctx, meta } = await readSnapshot(records, []);
  return { epoch: meta.epoch, seq: meta.head, scoreHidden: ctx.scoreHidden };
}

/** Reads at most `max` bytes of a body, then cancels the rest of the stream. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}

/**
 * The webhook delivery engine of one owner: `dispatch` turns the change feed
 * into deliveries, `deliverDue` sends what is due. The change feed is the
 * outbox: each endpoint's cursor and its deliveries move in one store
 * transaction, so no change to the latest state is missed and none is queued
 * twice. Run `tick` from a single timer per process (single-flight).
 */
export function createWebhookEngine(deps: WebhookEngineDeps) {
  const store = deps.store;
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS;
  const rowsPerDispatch = deps.rowsPerDispatch ?? DEFAULT_ROWS_PER_DISPATCH;
  const newId = deps.newId ?? newDeliveryId;

  async function dispatchEndpoint(endpoint: WebhookEndpoint): Promise<DispatchResult> {
    const base = { endpointId: endpoint.id, deliveries: 0, hasMore: false };
    const stored = await store.getCursor(endpoint.id);
    const records = await deps.openRecords();
    const after = stored?.seq ?? 0;
    const wantsNothing = endpoint.collections !== null && endpoint.collections.length === 0;
    const statements =
      stored === null || wantsNothing
        ? []
        : [
            changesQuery({
              after,
              collections: endpoint.collections,
              withRecords: endpoint.includeRecords,
              limit: rowsPerDispatch + 1,
            }),
          ];
    const { ctx, meta, results } = await readSnapshot(records, statements);
    const current = { epoch: meta.epoch, scoreHidden: ctx.scoreHidden };

    // No cursor yet: start at the store's head, history is not replayed.
    if (stored === null) {
      const cursor: EndpointCursor = { ...current, seq: meta.head };
      const ok = await store.commitDispatch({
        endpointId: endpoint.id,
        expectedRevision: endpoint.configRevision,
        expectedCursor: null,
        deliveries: [],
        cursor,
      });
      return { ...base, outcome: ok ? 'committed' : 'conflict' };
    }

    // A reset cursor (wipe purge) adopts the epoch it reads now. Every row it
    // reads was written after the wipe, so nothing before it is replayed.
    let resync: ResyncReason | null = null;
    if (stored.epoch !== null && stored.epoch !== meta.epoch) resync = 'epoch_changed';
    else if (stored.epoch !== null && stored.seq < meta.prunedThrough) resync = 'deletions_pruned';
    else if (stored.scoreHidden !== null && stored.scoreHidden !== ctx.scoreHidden) {
      resync = 'visibility_changed';
    }

    const rows: SqlRow[] = results[0] ?? [];
    const page = rows.slice(0, rowsPerDispatch);
    const hasMore = rows.length > rowsPerDispatch;
    const last = page.at(-1);
    // Never past rows not turned into deliveries; with a short page, up to the
    // head (rows hidden from this endpoint must not hold its cursor back).
    const to = hasMore && last ? numberOf(last.change_seq) : Math.max(after, meta.head);
    const t = now();

    const deliveries: NewDelivery[] = [];
    if (resync) {
      const d = buildResyncDelivery({
        endpoint,
        reason: resync,
        epoch: meta.epoch,
        cursor: after,
        now: t,
        newId,
      });
      if (d) deliveries.push(d);
    }
    deliveries.push(
      ...buildChangeDeliveries({
        endpoint,
        rows: page,
        state: current,
        from: after,
        to,
        now: t,
        newId,
      }),
    );
    const cursor: EndpointCursor = { ...current, seq: to };
    if (deliveries.length === 0 && sameCursor(cursor, stored)) {
      return { ...base, outcome: 'idle' };
    }
    const ok = await store.commitDispatch({
      endpointId: endpoint.id,
      expectedRevision: endpoint.configRevision,
      expectedCursor: stored,
      deliveries,
      cursor,
    });
    return ok
      ? { ...base, outcome: 'committed', deliveries: deliveries.length, hasMore }
      : { ...base, outcome: 'conflict' };
  }

  /** Turns each enabled endpoint's new changes into deliveries. */
  async function dispatch(): Promise<DispatchResult[]> {
    const out: DispatchResult[] = [];
    for (const endpoint of await store.listEndpoints()) {
      // A disabled endpoint keeps its cursor and catches up once enabled again.
      if (!endpoint.enabled) continue;
      try {
        out.push(await dispatchEndpoint(endpoint));
      } catch (error) {
        out.push({
          endpointId: endpoint.id,
          outcome: 'error',
          deliveries: 0,
          hasMore: false,
          error,
        });
      }
    }
    return out;
  }

  async function send(
    endpoint: WebhookEndpoint,
    delivery: WebhookDelivery & { body: string },
    at: number,
  ): Promise<{
    ok: boolean;
    statusCode: number | null;
    error: string | null;
    excerpt: string | null;
  }> {
    try {
      await deps.validateTarget?.(endpoint.url);
    } catch (err) {
      return {
        ok: false,
        statusCode: null,
        error: `target refused: ${err instanceof Error ? err.message : String(err)}`,
        excerpt: null,
      };
    }
    const secrets = [endpoint.secret];
    if (
      endpoint.previousSecret &&
      endpoint.previousValidUntil !== null &&
      endpoint.previousValidUntil > at
    ) {
      secrets.push(endpoint.previousSecret);
    }
    const headers = webhookHeaders({
      id: delivery.id,
      timestampSeconds: Math.floor(at / 1000),
      body: delivery.body,
      secrets,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(endpoint.url, {
        method: 'POST',
        headers,
        body: delivery.body,
        // A redirect is a failed attempt: following it would send the body
        // (and its signature) to a target nobody configured.
        redirect: 'manual',
        signal: controller.signal,
      });
      const excerpt = await readCapped(res.body, RESPONSE_EXCERPT_BYTES);
      const ok = res.status >= 200 && res.status < 300;
      return { ok, statusCode: res.status, error: ok ? null : `HTTP ${res.status}`, excerpt };
    } catch (err) {
      const error = controller.signal.aborted
        ? `timeout after ${timeoutMs} ms`
        : err instanceof Error
          ? err.message
          : String(err);
      return { ok: false, statusCode: null, error, excerpt: null };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One attempt of a pending delivery, now. Refuses (and cancels) a delivery
   * built under another endpoint revision or store epoch, or whose body is
   * gone; holds it without using an attempt while the endpoint is disabled or
   * the server holds its events.
   */
  async function attempt(deliveryId: string): Promise<AttemptResult> {
    const delivery = await store.getDelivery(deliveryId);
    if (!delivery || delivery.status !== 'pending') return { outcome: 'skipped', delivery };
    const endpoint = await store.getEndpoint(delivery.endpointId);
    const refuse = async (reason: string): Promise<AttemptResult> => {
      await store.cancelDelivery(delivery.id, reason);
      return { outcome: 'cancelled', reason, delivery: await store.getDelivery(delivery.id) };
    };
    if (!endpoint) return refuse('endpoint_deleted');
    if (delivery.endpointRevision !== endpoint.configRevision) return refuse('revision_changed');
    if (delivery.body === null) return refuse('body_purged');
    if (delivery.epoch !== null) {
      const cursor = await store.getCursor(endpoint.id);
      if (cursor?.epoch !== delivery.epoch) return refuse('epoch_changed');
    }
    if (!endpoint.enabled || (await deps.hold?.())) return { outcome: 'held', delivery };

    const at = now();
    const result = await send(endpoint, { ...delivery, body: delivery.body }, at);
    const attempts = delivery.attempts + 1;
    let record: AttemptRecord;
    let disabled = false;
    if (result.ok) {
      record = {
        delivery: {
          status: 'succeeded',
          attempts,
          nextAttemptAt: null,
          lastAttemptAt: at,
          lastStatusCode: result.statusCode,
          lastError: null,
          responseExcerpt: result.excerpt,
          deliveredAt: at,
        },
        endpoint: { lastSuccessAt: at, failingSince: null },
      };
    } else {
      const delay = DELIVERY_SCHEDULE_MS[attempts];
      const failingSince = endpoint.failingSince ?? at;
      disabled = at - failingSince >= AUTO_DISABLE_AFTER_MS;
      record = {
        delivery: {
          status: delay === undefined ? 'failed' : 'pending',
          attempts,
          nextAttemptAt: delay === undefined ? null : at + delay,
          lastAttemptAt: at,
          lastStatusCode: result.statusCode,
          lastError: result.error,
          responseExcerpt: result.excerpt,
          deliveredAt: null,
        },
        endpoint: {
          lastFailureAt: at,
          failingSince,
          ...(disabled ? { enabled: false, disabledReason: 'failing' } : {}),
        },
      };
    }
    await store.recordAttempt(delivery.id, record);
    const updated = (await store.getDelivery(delivery.id)) ?? delivery;
    if (disabled) {
      const after = await store.getEndpoint(endpoint.id);
      if (after) await deps.onEndpointDisabled?.(after);
    }
    const outcome = result.ok
      ? 'succeeded'
      : record.delivery.status === 'failed'
        ? 'failed'
        : 'retrying';
    return { outcome, delivery: updated };
  }

  /**
   * Sends every delivery due now. Endpoints run side by side, the deliveries
   * of one endpoint one after another, so each attempt sees the endpoint as
   * the one before left it (a burst of failures disables it once, and the
   * rest of the burst is held).
   */
  async function deliverDue(options: { limit?: number; concurrency?: number } = {}) {
    const due = await store.dueDeliveries(now(), options.limit ?? 100);
    const byEndpoint = new Map<string, WebhookDelivery[]>();
    for (const d of due) {
      const list = byEndpoint.get(d.endpointId);
      if (list) list.push(d);
      else byEndpoint.set(d.endpointId, [d]);
    }
    const groups = [...byEndpoint.values()];
    const results: AttemptResult[] = [];
    let next = 0;
    const worker = async () => {
      while (next < groups.length) {
        for (const delivery of groups[next++]!) results.push(await attempt(delivery.id));
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 4) }, worker));
    return results;
  }

  let running: Promise<unknown> | null = null;
  /** `dispatch` then `deliverDue`; a tick while one runs joins it (single-flight). */
  async function tick() {
    running ??= (async () => {
      try {
        const dispatched = await dispatch();
        const attempted = await deliverDue();
        return { dispatched, attempted };
      } finally {
        running = null;
      }
    })();
    return running as Promise<{ dispatched: DispatchResult[]; attempted: AttemptResult[] }>;
  }

  return { dispatch, deliverDue, attempt, tick };
}

export type WebhookEngine = ReturnType<typeof createWebhookEngine>;

/**
 * The retention cutoffs at `now`: bodies (and response excerpts) after
 * `bodyDays`, delivery rows after `rowDays` (Zyke Cloud: 7 and 30;
 * self-hosted: `WEBHOOK_DELIVERY_RETENTION_DAYS` for both).
 */
export function retentionCutoffs(now: number, bodyDays: number, rowDays: number) {
  return { bodiesBefore: now - bodyDays * DAY, rowsBefore: now - rowDays * DAY };
}
