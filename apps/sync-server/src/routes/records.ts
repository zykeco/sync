import type { AuthConfig, RecordsStore } from '@zykeco/server-core';
import { DeletionsBatchWrite, RecordsBatchWrite } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { isCollection } from '../collections.js';
import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

/**
 * Generic, collection-agnostic sync routes. Mounted at `/v1/sync`, so the
 * effective endpoints are:
 *
 *   POST /v1/sync/:collection/batch    upsert a batch of records
 *   POST /v1/sync/:collection/delete   hard-delete records by id
 *
 * The `:collection` segment is validated against the known-collection
 * allowlist; unknown collections 404 rather than silently storing junk.
 */
export function recordsRoutes(store: RecordsStore, auth: AuthConfig): Hono {
  const app = new Hono();

  app.post('/:collection/batch', requireAuth('write', auth), async (c) => {
    const collection = c.req.param('collection');
    if (!isCollection(collection)) {
      return c.json({ code: 'not_found', message: `unknown collection: ${collection}` }, 404);
    }
    const body = await parseJsonBody(c, RecordsBatchWrite);
    if (body instanceof Response) return body;
    const serverNowMs = Date.now();
    const stored = await store.upsertBatch(collection, body.rows, serverNowMs);
    return c.json({ stored, serverNowMs });
  });

  app.post('/:collection/delete', requireAuth('write', auth), async (c) => {
    const collection = c.req.param('collection');
    if (!isCollection(collection)) {
      return c.json({ code: 'not_found', message: `unknown collection: ${collection}` }, 404);
    }
    const body = await parseJsonBody(c, DeletionsBatchWrite);
    if (body instanceof Response) return body;
    const deleted = await store.deleteBatch(collection, body.ids);
    return c.json({ deleted, serverNowMs: Date.now() });
  });

  return app;
}
