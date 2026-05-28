import type { ActivityHeartRateStore, AuthConfig } from '@zykeco/server-core';
import { ActivityHeartRatesBatchWrite, DeletionsBatchWrite } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

export function activityHeartRateRoutes(store: ActivityHeartRateStore, auth: AuthConfig): Hono {
  const app = new Hono();

  app.post('/batch', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, ActivityHeartRatesBatchWrite);
    if (body instanceof Response) return body;
    const serverNowMs = Date.now();
    const stored = await store.upsertBatch(body.rows, serverNowMs);
    return c.json({ stored, serverNowMs });
  });

  app.post('/delete', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, DeletionsBatchWrite);
    if (body instanceof Response) return body;
    const deleted = await store.deleteBatch(body.ids);
    return c.json({ deleted, serverNowMs: Date.now() });
  });

  return app;
}
