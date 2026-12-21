import {
  accessOfManifest,
  intersectAccess,
  SHARE_EVERYTHING,
  type SharingManifest,
} from '@zykeco/sync-protocol';

import { changesQuery } from '../read/changes.js';
import { readSnapshot } from '../read/context.js';
import { accessFingerprint } from '../read/sharing.js';
import { numberOf, type SqlClient, type SqlRow } from '../sql.js';
import { accessCoversGroups, endpointAccess } from './endpoints.js';
import {
  buildChangeDeliveries,
  buildResyncDelivery,
  buildSharingResyncDelivery,
  newDeliveryId,
} from './events.js';
import type {
  AttemptRecord,
  EndpointCursor,
  NewDelivery,
  ResyncReason,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookStore,
} from './model.js';
import { createSendGate, type SendGate } from './gate.js';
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
  /**
   * The transport every attempt is sent with. For endpoints a user
   * configures, it must enforce the target policy on the connection it
   * actually opens (Zyke Cloud: resolve, refuse private addresses and connect
   * to the checked address, so DNS cannot change in between).
   * {@link validateTarget} alone cannot bind its answer to that connection.
   * A self-hosted server that delivers into its own network passes `fetch`.
   */
  fetch: typeof fetch;
  /**
   * The owner's send gate, shared with the server's wipe purge, endpoint
   * changes and the sync writes that may hide the Ready Score (writes to
   * `user_profile`), which all run in its exclusive section (see
   * `createSendGate`). Keep one per owner for as long as the process runs;
   * default: one of this engine's own (`engine.exclusive`).
   */
  gate?: SendGate;
  /** The clock (UTC ms); every time the engine writes comes from it. */
  now?: () => number;
  /** For the whole attempt, reading the response included. */
  timeoutMs?: number;
  rowsPerDispatch?: number;
  /**
   * A pre-check before every attempt, outside the send gate and bounded by
   * the timeout; throw to refuse the target. A refusal (or no answer in time)
   * counts as a failed attempt and sends nothing. The request goes out only
   * to the URL it checked. Not a substitute for a
   * transport that enforces the policy on its connection (see {@link fetch}).
   */
  validateTarget?: (url: string) => void | Promise<void>;
  /**
   * While it answers true, nothing is sent and no attempt is used up (the
   * backend's termination gate holds a blocked user's events). Asked again
   * inside the send gate right before the send, bounded by the timeout: keep
   * it a fast lookup, and turn it on inside `exclusive` so no attempt is
   * still sending once that section ends. Throwing or not answering in time
   * holds.
   */
  hold?: () => boolean | Promise<boolean>;
  /**
   * What the owner shares with the server (the stored policy's manifest).
   * Every body is built for the endpoint's groups intersected with it, rows
   * and fields, and the final check before a send refuses a delivery whose
   * `groups` it no longer shares. Read once per dispatch and once per
   * attempt (bounded by the timeout; throwing or not answering in time
   * holds the attempt and fails the dispatch). Default: everything.
   */
  sharingOf?: () => SharingManifest | Promise<SharingManifest>;
  /**
   * The sharing fence: true while a change of the owner's sharing policy is
   * being enforced (Zyke Cloud: a `sync_sharing_enforcements` row). While it
   * answers true nothing is dispatched, an attempt is put back unchanged (the
   * check runs inside the send gate after the body was loaded, right before
   * the send; no attempt is used up), an attempt that ends meanwhile stores
   * its result without the response excerpt, and the routes answer `423
   * data_deleting` to a manual retry and show no bodies. Bounded by the
   * timeout; throwing or not answering in time counts as fenced. Raise it
   * before `drainUser`. Default: never fenced.
   */
  sharingFenced?: () => boolean | Promise<boolean>;
  /**
   * Called after the engine disabled an endpoint (the backend sends a mail),
   * outside the send gate: a slow notification never delays a purge.
   */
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
  const doFetch = deps.fetch;
  const gate = deps.gate ?? createSendGate();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS;
  const rowsPerDispatch = deps.rowsPerDispatch ?? DEFAULT_ROWS_PER_DISPATCH;
  const newId = deps.newId ?? newDeliveryId;

  /**
   * The owner's dispatch lock: one dispatch at a time, and `drainUser` and
   * the sharing purge wait for the one in flight.
   */
  let dispatchTail: Promise<unknown> = Promise.resolve();
  function withDispatchLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = dispatchTail.then(fn, fn);
    dispatchTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function dispatchEndpoint(
    endpoint: WebhookEndpoint,
    manifest: SharingManifest,
  ): Promise<DispatchResult> {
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
    // The body's access: the endpoint's groups and what the user shares. Its
    // feed cursors are bound to it, so a reader with the same access (a key
    // granting the endpoint's groups) continues them.
    const access = intersectAccess(endpointAccess(endpoint), accessOfManifest(manifest));
    deliveries.push(
      ...buildChangeDeliveries({
        endpoint,
        rows: page,
        state: { ...current, access: accessFingerprint(access) },
        from: after,
        to,
        now: t,
        newId,
        access,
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

  /**
   * Turns each enabled endpoint's new changes into deliveries, under the
   * owner's dispatch lock. Nothing while the sharing fence is up; the
   * manifest is read after the fence, so a dispatch that misses a fence
   * raised meanwhile is waited for by `drainUser` and cleaned up by the
   * sharing purge.
   */
  function dispatch(): Promise<DispatchResult[]> {
    return withDispatchLock(async () => {
      if (await fencedNow()) return [];
      const out: DispatchResult[] = [];
      const endpoints = (await store.listEndpoints()).filter((e) => e.enabled);
      let manifest: SharingManifest;
      try {
        manifest = await manifestNow();
      } catch (error) {
        return endpoints.map((e) => ({
          endpointId: e.id,
          outcome: 'error' as const,
          deliveries: 0,
          hasMore: false,
          error,
        }));
      }
      // A disabled endpoint keeps its cursor and catches up once enabled again.
      for (const endpoint of endpoints) {
        try {
          out.push(await dispatchEndpoint(endpoint, manifest));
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
    });
  }

  /** The owner's manifest now, bounded by the timeout (throws when it fails or does not answer). */
  async function manifestNow(): Promise<SharingManifest> {
    if (!deps.sharingOf) return SHARE_EVERYTHING;
    const sharingOf = deps.sharingOf;
    let manifest: SharingManifest = SHARE_EVERYTHING;
    const refused = await withDeadline(async () => {
      manifest = await sharingOf();
    }, 'sharing policy');
    if (refused !== null) throw new Error(refused);
    return manifest;
  }

  /** Whether the sharing fence is up, bounded: an error or no answer in time counts as fenced. */
  async function fencedNow(): Promise<boolean> {
    if (!deps.sharingFenced) return false;
    const fenced = deps.sharingFenced;
    let answer = true;
    const refused = await withDeadline(async () => {
      answer = await fenced();
    }, 'sharing fence');
    return refused !== null || answer;
  }

  /**
   * Whether the owner still shares every group a delivery's body may carry:
   * for a body that needs full access (`groups: null`), whether the owner
   * shares everything (`mode: 'all'`; a `custom` manifest never passes, even
   * one listing every group). `null`: no answer (the attempt is held).
   */
  async function stillShared(delivery: WebhookDelivery): Promise<boolean | null> {
    if (!deps.sharingOf || delivery.eventType !== 'records.changed') return true;
    if (delivery.groups !== null && delivery.groups.length === 0) return true;
    try {
      return accessCoversGroups(accessOfManifest(await manifestNow()), delivery.groups);
    } catch {
      return null;
    }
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

  type Checked =
    | { ok: true; delivery: WebhookDelivery & { body: string }; endpoint: WebhookEndpoint }
    /** `refused`: it would be cancelled (a preflight only reports it, see {@link check}). */
    | { ok: false; result: AttemptResult; refused?: true };

  /** Whether the Ready Score is hidden now, read from the owner's profile. */
  async function scoreHiddenNow(): Promise<boolean> {
    return (await readSnapshot(await deps.openRecords(), [])).ctx.scoreHidden;
  }

  /**
   * Whether a delivery may go out now, read fresh: refuses it for good when
   * it can never be sent, holds it while the endpoint is disabled or the
   * server holds the owner. The score visibility is read last, after every
   * other await, so the answer is the one the send goes out under.
   *
   * Only the final check, inside the send gate, cancels a refused delivery
   * (`final`). The preflight outside the gate only reports it: its reads may
   * straddle an endpoint change (the delivery read before the change moved it
   * to the new revision, the endpoint after), and cancelling on such a mixed
   * view would destroy a `data.wiped` the change just kept.
   */
  async function check(deliveryId: string, final: boolean): Promise<Checked> {
    const delivery = await store.getDelivery(deliveryId);
    if (!delivery || delivery.status !== 'pending') {
      return { ok: false, result: { outcome: 'skipped', delivery } };
    }
    const refuse = async (reason: string): Promise<Checked> => {
      if (!final) return { ok: false, result: { outcome: 'held', delivery }, refused: true };
      await store.cancelDelivery(delivery.id, reason);
      return {
        ok: false,
        result: { outcome: 'cancelled', reason, delivery: await store.getDelivery(delivery.id) },
      };
    };
    const endpoint = await store.getEndpoint(delivery.endpointId);
    if (!endpoint) return refuse('endpoint_deleted');
    if (delivery.endpointRevision !== endpoint.configRevision) return refuse('revision_changed');
    if (delivery.body === null) return refuse('body_purged');
    if (delivery.epoch !== null) {
      const cursor = await store.getCursor(endpoint.id);
      if (cursor?.epoch !== delivery.epoch) return refuse('epoch_changed');
    }
    // A test is sent to a disabled endpoint too: it checks the endpoint before re-enabling.
    const disabled = !endpoint.enabled && delivery.eventType !== 'webhook.test';
    // The sharing fence, after the body was loaded: put back unchanged.
    if (disabled || (await fencedNow()) || (await heldNow())) {
      return { ok: false, result: { outcome: 'held', delivery } };
    }
    // A body that names a group the owner no longer shares is never sent (the
    // sharing purge deletes it; this covers a server without a fence).
    const shared = await stillShared(delivery);
    if (shared === null) return { ok: false, result: { outcome: 'held', delivery } };
    if (!shared) return refuse('sharing_changed');
    // A body built while the score was shown must not go out once it is hidden
    // (the receiver gets `data.resync_required` instead).
    if (delivery.holdsScore && (await scoreHiddenNow())) return refuse('visibility_changed');
    return { ok: true, delivery: { ...delivery, body: delivery.body }, endpoint };
  }

  /**
   * The server's hold, bounded by the timeout: one that throws or does not
   * answer in time holds the attempt (nothing is sent, no attempt used up).
   */
  async function heldNow(): Promise<boolean> {
    if (!deps.hold) return false;
    const hold = deps.hold;
    let answer = true;
    const refused = await withDeadline(async () => {
      answer = await hold();
    }, 'hold');
    return refused !== null || answer;
  }

  /** `fn`, or a refusal once `timeoutMs` has passed. */
  async function withDeadline(fn: () => unknown, label: string): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve()
          .then(fn)
          .then(
            () => null,
            (err: unknown) => `${label}: ${err instanceof Error ? err.message : String(err)}`,
          ),
        new Promise<string>((resolve) => {
          timer = setTimeout(
            () => resolve(`${label}: no answer within ${timeoutMs} ms`),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Each endpoint's attempts, one after another, whoever starts them (a tick or a route). */
  const endpointChains = new Map<string, Promise<unknown>>();

  function onEndpointChain<T>(endpointId: string, fn: () => Promise<T>): Promise<T> {
    const run = (endpointChains.get(endpointId) ?? Promise.resolve()).then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    endpointChains.set(endpointId, tail);
    void tail.then(() => {
      if (endpointChains.get(endpointId) === tail) endpointChains.delete(endpointId);
    });
    return run;
  }

  /**
   * One attempt of a pending delivery, now. Attempts to the same endpoint run
   * one after another, whoever starts them: a test sent by a route and a tick
   * never send one delivery twice or count one failure streak twice. Each
   * attempt is bounded (the timeouts), so the chain always moves.
   */
  async function attempt(deliveryId: string): Promise<AttemptResult> {
    const delivery = await store.getDelivery(deliveryId);
    if (!delivery) return { outcome: 'skipped', delivery: null };
    return onEndpointChain(delivery.endpointId, () => attemptNow(deliveryId));
  }

  /**
   * The attempt itself, in two steps.
   *
   * 1. Outside the send gate: a first check, then the target pre-check
   *    (bounded by the timeout). A purge or an endpoint change never waits
   *    for it.
   * 2. Inside the gate's shared section: the final check (the server's hold
   *    bounded by the timeout, the score visibility last), then the request,
   *    then the result. Wipe purges, endpoint changes and writes that may hide
   *    the score run in the exclusive section, so none of them can commit
   *    between the final check and the send. `hold` and the request are
   *    bounded by the timeout; the store reads and the result write are
   *    bounded only by the store adapters' own database deadlines.
   *
   * `onEndpointDisabled` runs after the gate is released, bounded too.
   */
  async function attemptNow(deliveryId: string): Promise<AttemptResult> {
    const first = await check(deliveryId, false);
    // A refusal is decided again, and acted on, under the gate.
    if (!first.ok && !first.refused) return first.result;
    const validated = first.ok ? first.endpoint.url : null;
    const refusedTarget =
      validated !== null && deps.validateTarget
        ? await withDeadline(() => deps.validateTarget!(validated), 'target refused')
        : null;

    let disabledEndpoint: string | null = null;
    const result = await gate.shared(async (): Promise<AttemptResult> => {
      const checked = await check(deliveryId, true);
      if (!checked.ok) return checked.result;
      const { delivery, endpoint } = checked;
      // The target was checked for another URL, or not at all (the preflight
      // saw a change half done): never send unchecked; the next tick sends it.
      if (endpoint.url !== validated) return { outcome: 'held', delivery };

      const at = now();
      const sent = refusedTarget
        ? { ok: false, statusCode: null, error: refusedTarget, excerpt: null }
        : await send(endpoint, delivery, at);
      const attempts = delivery.attempts + 1;
      // The result is written with the fence checked first: an attempt that
      // ends after the fence went up keeps its status code, never the excerpt
      // (the receiver may echo what it got).
      const excerpt = sent.excerpt !== null && !(await fencedNow()) ? sent.excerpt : null;
      let record: AttemptRecord;
      if (sent.ok) {
        record = {
          delivery: {
            status: 'succeeded',
            attempts,
            nextAttemptAt: null,
            lastAttemptAt: at,
            lastStatusCode: sent.statusCode,
            lastError: null,
            responseExcerpt: excerpt,
            deliveredAt: at,
          },
          endpoint: { lastSuccessAt: at, failingSince: null },
        };
      } else {
        // A test answers its request: one attempt, retried by hand if at all.
        const delay =
          delivery.eventType === 'webhook.test' ? undefined : DELIVERY_SCHEDULE_MS[attempts];
        const failingSince = endpoint.failingSince ?? at;
        const disable = endpoint.enabled && at - failingSince >= AUTO_DISABLE_AFTER_MS;
        if (disable) disabledEndpoint = endpoint.id;
        record = {
          delivery: {
            status: delay === undefined ? 'failed' : 'pending',
            attempts,
            nextAttemptAt: delay === undefined ? null : at + delay,
            lastAttemptAt: at,
            lastStatusCode: sent.statusCode,
            lastError: sent.error,
            responseExcerpt: excerpt,
            deliveredAt: null,
          },
          endpoint: {
            lastFailureAt: at,
            failingSince,
            ...(disable ? { enabled: false, disabledReason: 'failing' } : {}),
          },
        };
      }
      await store.recordAttempt(delivery.id, record);
      const updated = (await store.getDelivery(delivery.id)) ?? delivery;
      const outcome = sent.ok
        ? 'succeeded'
        : record.delivery.status === 'failed'
          ? 'failed'
          : 'retrying';
      return { outcome, delivery: updated };
    });

    if (disabledEndpoint !== null && deps.onEndpointDisabled) {
      const after = await store.getEndpoint(disabledEndpoint);
      // Bounded and outside the gate: a stalled or failing notification
      // neither blocks a purge nor the next tick.
      const notify = deps.onEndpointDisabled;
      if (after) await withDeadline(() => notify(after), 'disable notification');
    }
    return result;
  }

  /**
   * Sends every delivery due now. Endpoints run side by side, the deliveries
   * of one endpoint one after another, so each attempt sees the endpoint as
   * the one before left it (a burst of failures disables it once, and the
   * rest of the burst is held).
   */
  async function deliverDue(options: { limit?: number; concurrency?: number } = {}) {
    // Held as a whole: selecting rows that cannot move would fill every batch.
    // Disabled endpoints' rows are left out by `dueDeliveries` for the same reason.
    if (await deps.hold?.()) return [];
    if (await fencedNow()) return [];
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

  /**
   * Runs `fn` while no attempt of this owner is in flight or starts: the wipe
   * purge and endpoint changes go through here (or through the shared gate).
   */
  const exclusive = <T>(fn: () => Promise<T>) => gate.exclusive(fn);

  /** Where a new endpoint starts in the change feed: the store's head (see `initialCursor`). */
  const headCursor = async () => initialCursor(await deps.openRecords());

  /**
   * Waits until no dispatch and no attempt of this owner is in flight: takes
   * the dispatch lock and the send gate's exclusive section, then releases
   * both. Raise the sharing fence first: what starts afterwards finds it and
   * does nothing. A request already sent cannot be recalled; this waits for
   * its result (bounded by the attempt timeout).
   */
  const drainUser = (): Promise<void> =>
    withDispatchLock(() => gate.exclusive(async () => undefined));

  /**
   * The sharing purge of the owner's webhook copies (see
   * `WebhookStore.purgeForSharing`), with one `data.resync_required`
   * (`sharing_changed`) per subscribed endpoint, built and committed under
   * the dispatch lock and in the send gate's exclusive section. Run it after
   * the records store was cleaned for `manifest`, while the fence is up.
   */
  const purgeForSharing = (input: { revision: number; manifest: SharingManifest }) =>
    withDispatchLock(() =>
      gate.exclusive(async () => {
        const at = now();
        const deliveries = (await store.listEndpoints())
          .map((endpoint) =>
            buildSharingResyncDelivery({ endpoint, revision: input.revision, now: at }),
          )
          .filter((d): d is NewDelivery => d !== null);
        await store.purgeForSharing({ ...input, deliveries });
      }),
    );

  return {
    dispatch,
    deliverDue,
    attempt,
    tick,
    exclusive,
    /**
     * Runs `fn` in the gate's shared section: no wipe purge, endpoint change
     * or score visibility change commits meanwhile (a route reading the
     * delivery log decides what to show from one consistent view).
     */
    shared: <T>(fn: () => Promise<T>) => gate.shared(fn),
    /** Whether the Ready Score is hidden now (a manual retry checks it). */
    scoreHidden: scoreHiddenNow,
    /** Whether the sharing fence is up (bounded; an error or no answer counts as up). */
    sharingFenced: fencedNow,
    /**
     * The owner's manifest now (`sharingOf`, bounded; throws when it fails or
     * does not answer in time; everything without `sharingOf`).
     */
    sharing: manifestNow,
    drainUser,
    purgeForSharing,
    headCursor,
  };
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
