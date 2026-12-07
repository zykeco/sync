import type {
  AttemptRecord,
  CommitDispatchInput,
  EndpointCursor,
  NewDelivery,
  WebhookDelivery,
  WebhookEndpoint,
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
            endpoints.get(d.endpointId)?.enabled !== false,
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

  return {
    store,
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
