import type {
  AuthConfig,
  DailyMetricsStore,
  SleepSessionsStore,
  WeeklyMetricsStore,
} from '@zykeco/server-core';
import { WipeRequest } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

export function wipeRoutes(
  stores: {
    dailyMetrics: DailyMetricsStore;
    weeklyMetrics: WeeklyMetricsStore;
    sleepSessions: SleepSessionsStore;
  },
  auth: AuthConfig,
): Hono {
  const app = new Hono();

  app.post('/', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, WipeRequest);
    if (body instanceof Response) return body;

    const [dailyMetrics, weeklyMetrics, sleepSessions] = await Promise.all([
      stores.dailyMetrics.wipeAll(),
      stores.weeklyMetrics.wipeAll(),
      stores.sleepSessions.wipeAll(),
    ]);

    return c.json({
      wiped: { dailyMetrics, weeklyMetrics, sleepSessions },
      serverNowMs: Date.now(),
    });
  });

  return app;
}
