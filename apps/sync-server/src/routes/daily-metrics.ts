import type { AuthConfig } from '@zykeco/server-core';
import type { DailyMetricsStore } from '@zykeco/server-core';
import { DailyMetricsBatchWrite } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { requireAuth } from './auth.js';
import { parseJsonBody, parseRange, parseSinceLimit } from './validate.js';

export function dailyMetricsRoutes(store: DailyMetricsStore, auth: AuthConfig): Hono {
  const app = new Hono();

  app.post('/batch', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, DailyMetricsBatchWrite);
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
    const metric = c.req.query('metric');
    const rows = await store.fetchRange({
      fromIso: parsed.fromIso,
      toIso: parsed.toIso,
      limit: parsed.limit,
      ...(metric ? { metricKey: metric } : {}),
    });
    return c.json({ rows, serverNowMs: Date.now() });
  });

  return app;
}
