import { accessOfManifest } from '@zykeco/sync-protocol';

import { accessCoversGroups } from './endpoints.js';
import { endpointWants } from './events.js';
import type {
  AttemptRecord,
  CommitDispatchInput,
  EndpointCursor,
  NewDelivery,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookManagementStore,
  WebhookStore,
} from './model.js';
import { WIPE_RESET_CURSOR } from './model.js';

const clone = <T>(value: T): T => structuredClone(value);

const sameCursor = (a: EndpointCursor | null, b: EndpointCursor | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.epoch === b.epoch &&
    a.seq === b.seq &&
    a.scoreHidden === b.scoreHidden);

function toDelivery(d: NewDelivery): WebhookDelivery {
  return {
    ...d,
    status: 'pending',
    attempts: 0,
    lastAttemptAt: null,
    lastStatusCode: null,
    lastError: null,
    responseExcerpt: null,
    deliveredAt: null,
  };
}

/**
 * An in-memory {@link WebhookStore}: the reference implementation of the
 * store contract, for tests and for servers' own test harnesses. Not durable.
 */
export function createMemoryWebhookStore() {
  const endpoints = new Map<string, WebhookEndpoint>();
  const cursors = new Map<string, EndpointCursor>();
  const deliveries = new Map<string, WebhookDelivery>();
  const appliedWipes = new Set<string>();

  const store: WebhookStore = {
    async listEndpoints() {
      return [...endpoints.values()].map(clone);
    },
    async getEndpoint(id) {
      const e = endpoints.get(id);
      return e ? clone(e) : null;
    },
    async getCursor(endpointId) {
      const c = cursors.get(endpointId);
      return c ? clone(c) : null;
    },
    async commitDispatch(input: CommitDispatchInput) {
      const endpoint = endpoints.get(input.endpointId);
      if (!endpoint || endpoint.configRevision !== input.expectedRevision) return false;
      if (!sameCursor(cursors.get(input.endpointId) ?? null, input.expectedCursor)) return false;
      for (const d of input.deliveries) {
        if (!deliveries.has(d.id)) deliveries.set(d.id, toDelivery(clone(d)));
      }
      cursors.set(input.endpointId, clone(input.cursor));
      return true;
    },
    async dueDeliveries(now, limit) {
      return [...deliveries.values()]
        .filter(
          (d) =>
            d.status === 'pending' &&
            d.nextAttemptAt !== null &&
            d.nextAttemptAt <= now &&
            (d.eventType === 'webhook.test' || endpoints.get(d.endpointId)?.enabled !== false),
        )
        .sort((a, b) => a.nextAttemptAt! - b.nextAttemptAt! || a.createdAt - b.createdAt)
        .slice(0, limit)
        .map(clone);
    },
    async getDelivery(id) {
      const d = deliveries.get(id);
      return d ? clone(d) : null;
    },
    async recordAttempt(deliveryId, record: AttemptRecord) {
      const d = deliveries.get(deliveryId);
      if (!d || d.status !== 'pending') return;
      Object.assign(d, record.delivery);
      const e = endpoints.get(d.endpointId);
      if (e) Object.assign(e, record.endpoint);
    },
    async cancelDelivery(deliveryId, reason) {
      const d = deliveries.get(deliveryId);
      if (!d || d.status !== 'pending') return;
      d.status = 'cancelled';
      d.nextAttemptAt = null;
      d.lastError = `cancelled: ${reason}`;
      d.body = null;
      d.responseExcerpt = null;
    },
    async purgeForWipe({ wipeId, deliveries: wiped }) {
      if (appliedWipes.has(wipeId)) return;
      appliedWipes.add(wipeId);
      for (const d of deliveries.values()) {
        if (d.status === 'pending') {
          d.status = 'cancelled';
          d.nextAttemptAt = null;
          d.lastError = 'cancelled: data_wiped';
        }
        d.body = null;
        d.responseExcerpt = null;
      }
      for (const id of cursors.keys()) cursors.set(id, clone(WIPE_RESET_CURSOR));
      for (const d of wiped) {
        if (!deliveries.has(d.id)) deliveries.set(d.id, toDelivery(clone(d)));
      }
    },
    async purgeForSharing({ manifest, deliveries: queued }) {
      const access = accessOfManifest(manifest);
      const rewind = new Map<string, number>();
      for (const d of deliveries.values()) {
        if (d.status === 'pending' && d.eventType === 'records.changed') {
          const cursor = cursors.get(d.endpointId);
          if (d.cursorFrom !== null && cursor && d.epoch === cursor.epoch) {
            const lowest = rewind.get(d.endpointId);
            rewind.set(
              d.endpointId,
              lowest === undefined ? d.cursorFrom : Math.min(lowest, d.cursorFrom),
            );
          }
          d.status = 'cancelled';
          d.nextAttemptAt = null;
          d.lastError = 'cancelled: sharing_changed';
          d.body = null;
        }
        // A body that needs full access (`groups: null`) goes with any `custom` manifest.
        const withheld = d.eventType === 'records.changed' && !accessCoversGroups(access, d.groups);
        if (d.holdsRecords || withheld) d.body = null;
        d.responseExcerpt = null;
      }
      for (const [endpointId, to] of rewind) {
        const cursor = cursors.get(endpointId);
        if (cursor && to < cursor.seq) cursor.seq = to;
      }
      for (const d of queued) {
        if (!deliveries.has(d.id)) deliveries.set(d.id, toDelivery(clone(d)));
      }
    },
    async queueDelivery(delivery) {
      const endpoint = endpoints.get(delivery.endpointId);
      if (!endpoint || endpoint.configRevision !== delivery.endpointRevision) return false;
      if (!deliveries.has(delivery.id)) deliveries.set(delivery.id, toDelivery(clone(delivery)));
      return true;
    },
    async requeueDelivery(deliveryId, { expectedRevision, now }) {
      const d = deliveries.get(deliveryId);
      const endpoint = d && endpoints.get(d.endpointId);
      if (!d || !endpoint || d.body === null || d.status === 'cancelled') return false;
      if (endpoint.configRevision !== expectedRevision || d.endpointRevision !== expectedRevision) {
        return false;
      }
      d.status = 'pending';
      d.nextAttemptAt = now;
      d.deliveredAt = null;
      return true;
    },
    async listDeliveries(endpointId, { limit, after }) {
      const sorted = [...deliveries.values()]
        .filter((d) => d.endpointId === endpointId)
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .filter(
          (d) =>
            !after ||
            d.createdAt < after.createdAt ||
            (d.createdAt === after.createdAt && d.id < after.id),
        );
      const page = sorted.slice(0, limit);
      const last = page[page.length - 1];
      return {
        deliveries: page.map(clone),
        next: sorted.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
      };
    },
    async pruneDeliveries({ bodiesBefore, rowsBefore }) {
      for (const [id, d] of deliveries) {
        if (d.status === 'pending') continue;
        if (d.createdAt < rowsBefore) deliveries.delete(id);
        else if (d.createdAt < bodiesBefore) {
          d.body = null;
          d.responseExcerpt = null;
        }
      }
    },
  };

  const management: WebhookManagementStore = {
    async createEndpoint(endpoint, cursor) {
      endpoints.set(endpoint.id, clone(endpoint));
      cursors.set(endpoint.id, clone(cursor));
    },
    async replaceEndpoint(next, expectedRevision) {
      const current = endpoints.get(next.id);
      if (!current || current.configRevision !== expectedRevision) return false;
      endpoints.set(next.id, clone(next));
      if (next.configRevision === current.configRevision) return true;
      const cursor = cursors.get(next.id);
      let rewindTo: number | null = null;
      for (const d of deliveries.values()) {
        if (d.endpointId !== next.id || d.status !== 'pending') continue;
        if (d.endpointRevision >= next.configRevision) continue;
        if (
          (d.eventType === 'data.wiped' || d.eventType === 'data.resync_required') &&
          endpointWants(next, d.eventType)
        ) {
          d.endpointRevision = next.configRevision;
          continue;
        }
        if (
          d.eventType === 'records.changed' &&
          d.cursorFrom !== null &&
          cursor &&
          d.epoch === cursor.epoch
        ) {
          rewindTo = rewindTo === null ? d.cursorFrom : Math.min(rewindTo, d.cursorFrom);
        }
        d.status = 'cancelled';
        d.nextAttemptAt = null;
        d.lastError = 'cancelled: revision_changed';
        d.body = null;
        d.responseExcerpt = null;
      }
      if (cursor && rewindTo !== null && rewindTo < cursor.seq) cursor.seq = rewindTo;
      return true;
    },
    async deleteEndpoint(id) {
      if (!endpoints.delete(id)) return false;
      cursors.delete(id);
      for (const [key, d] of deliveries) if (d.endpointId === id) deliveries.delete(key);
      return true;
    },
  };

  return {
    store,
    /** The management writes (`/v1/webhooks` on a server whose endpoints are managed through the API). */
    management,
    /** Adds an endpoint, with its cursor when given (see `initialCursor`). */
    addEndpoint(endpoint: WebhookEndpoint, cursor?: EndpointCursor) {
      endpoints.set(endpoint.id, clone(endpoint));
      if (cursor) cursors.set(endpoint.id, clone(cursor));
    },
    /** Changes an endpoint in place (tests; the management API comes with the routes). */
    updateEndpoint(id: string, patch: Partial<WebhookEndpoint>) {
      const e = endpoints.get(id);
      if (!e) throw new Error(`no endpoint ${id}`);
      Object.assign(e, clone(patch));
    },
    deliveries: () => [...deliveries.values()].map(clone),
  };
}
