import type { AuthConfig, SleepSessionsStore } from '@zykeco/server-core';
import { SleepSessionsBatchWrite, type SleepSessionType } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { requireAuth } from './auth.js';
import { parseJsonBody, parseRange, parseSinceLimit } from './validate.js';

const SLEEP_TYPES = new Set<SleepSessionType>(['night', 'nap']);

export function sleepSessionsRoutes(store: SleepSessionsStore, auth: AuthConfig): Hono {
  const app = new Hono();

  app.post('/batch', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, SleepSessionsBatchWrite);
    if (body instanceof Response) return body;
    const serverNowMs = Date.now();
    const written = await store.upsertBatch(body.rows, serverNowMs);
    return c.json({ written, serverNowMs });
  });

  app.get('/', requireAuth('read', auth), async (c) => {
    const parsed = parseSinceLimit(c);
    if (parsed instanceof Response) return parsed;
    const rows = await store.fetchSince(parsed);
    return c.json({ rows, serverNowMs: Date.now() });
  });

  app.get('/range', requireAuth('read', auth), async (c) => {
    const parsed = parseRange(c);
    if (parsed instanceof Response) return parsed;
    const typeRaw = c.req.query('type');
    if (typeRaw !== undefined && !SLEEP_TYPES.has(typeRaw as SleepSessionType)) {
      return c.json({ code: 'bad_request', message: '`type` must be `night` or `nap`' }, 400);
    }
    const rows = await store.fetchRange({
      fromIso: parsed.fromIso,
      toIso: parsed.toIso,
      limit: parsed.limit,
      ...(typeRaw ? { type: typeRaw as SleepSessionType } : {}),
    });
    return c.json({ rows, serverNowMs: Date.now() });
  });

  return app;
}
