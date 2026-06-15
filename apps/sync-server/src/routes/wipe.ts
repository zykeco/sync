import type { AuthConfig, RecordsStore } from '@zykeco/server-core';
import { WipeRequest } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

export function wipeRoutes(store: RecordsStore, auth: AuthConfig): Hono {
  const app = new Hono();

  app.post('/', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, WipeRequest);
    if (body instanceof Response) return body;

    const deleted = await store.wipeAll();

    return c.json({ deleted, serverNowMs: Date.now() });
  });

  return app;
}
