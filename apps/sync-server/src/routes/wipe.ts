import type { AuthConfig, RecordsStore } from '@zykeco/server-core';
import { WipeRequest } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { DATA_DELETING, GATE_BUSY, type WriteGate } from '../sharing/gate.js';
import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

/**
 * `POST /v1/sync/wipe`: deletes every record. Runs exclusive in the write
 * gate (sync writes already admitted finish first), and answers
 * `423 data_deleting` while a sharing change runs. The sharing policy lives in
 * `store_meta` and is kept.
 */
export function wipeRoutes(store: RecordsStore, auth: AuthConfig, gate: WriteGate): Hono {
  const app = new Hono();

  app.post('/', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, WipeRequest);
    if (body instanceof Response) return body;

    const deleted = await gate.exclusive(() => store.wipeAll());
    if (deleted === GATE_BUSY) return c.json(DATA_DELETING, 423);

    return c.json({ deleted, serverNowMs: Date.now() });
  });

  return app;
}
