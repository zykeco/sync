import { filterBatchForSharing, type AuthConfig, type RecordsStore } from '@zykeco/server-core';
import {
  DeletionsBatchWrite,
  RecordsBatchWrite,
  type RecordId,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { isCollection } from '../collections.js';
import { DATA_DELETING, GATE_BUSY, type WriteGate } from '../sharing/gate.js';
import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

export interface RecordsRoutesDeps {
  store: RecordsStore;
  auth: AuthConfig;
  gate: WriteGate;
  /** The stored sharing manifest, read for every batch inside the gate. */
  manifest: () => Promise<SharingManifest>;
}

/**
 * Generic, collection-agnostic sync routes. Mounted at `/v1/sync`, so the
 * effective endpoints are:
 *
 *   POST /v1/sync/:collection/batch    upsert a batch of records
 *   POST /v1/sync/:collection/delete   hard-delete records by id
 *
 * The `:collection` segment is validated against the known-collection
 * allowlist; unknown collections 404 rather than silently storing junk.
 *
 * Both run shared in the write gate and answer `423 data_deleting` while a
 * sharing change or a wipe runs. A batch is filtered by the stored sharing
 * manifest first (`filterBatchForSharing`): rows of a withheld group are
 * dropped, withheld embedded fields stripped. A dropped row is acknowledged
 * in `stored` as if stored, so the client's cursor moves; `filtered` counts
 * the dropped and the stripped rows.
 */
export function recordsRoutes(deps: RecordsRoutesDeps): Hono {
  const { store, auth, gate } = deps;
  const app = new Hono();

  app.post('/:collection/batch', requireAuth('write', auth), async (c) => {
    const collection = c.req.param('collection');
    if (!isCollection(collection)) {
      return c.json({ code: 'not_found', message: `unknown collection: ${collection}` }, 404);
    }
    const body = await parseJsonBody(c, RecordsBatchWrite);
    if (body instanceof Response) return body;
    const result = await gate.shared(async () => {
      const manifest = await deps.manifest();
      const { rows, filtered } = filterBatchForSharing(collection, body.rows, manifest);
      const kept = new Set<RecordId>(rows.map((r) => r.id));
      const dropped = body.rows.filter((r) => !kept.has(r.id)).map((r) => r.id);
      const serverNowMs = Date.now();
      const written = await store.upsertBatch(collection, rows, serverNowMs);
      return { stored: [...written, ...dropped], serverNowMs, filtered };
    });
    if (result === GATE_BUSY) return c.json(DATA_DELETING, 423);
    return c.json(result);
  });

  app.post('/:collection/delete', requireAuth('write', auth), async (c) => {
    const collection = c.req.param('collection');
    if (!isCollection(collection)) {
      return c.json({ code: 'not_found', message: `unknown collection: ${collection}` }, 404);
    }
    const body = await parseJsonBody(c, DeletionsBatchWrite);
    if (body instanceof Response) return body;
    const deleted = await gate.shared(() => store.deleteBatch(collection, body.ids));
    if (deleted === GATE_BUSY) return c.json(DATA_DELETING, 423);
    return c.json({ deleted, serverNowMs: Date.now() });
  });

  return app;
}
