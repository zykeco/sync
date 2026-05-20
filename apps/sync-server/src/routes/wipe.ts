import type {
  AuthConfig,
  DailyMetricsStore,
  DailyStressBurdenStore,
  HeartRateMinuteStore,
  HrZoneHistoryStore,
  SleepSessionsStore,
  UserProfileStore,
  UserTimezonesStore,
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
    userTimezones: UserTimezonesStore;
    userProfile: UserProfileStore;
    dailyStressBurden: DailyStressBurdenStore;
    heartRateMinute: HeartRateMinuteStore;
    hrZoneHistory: HrZoneHistoryStore;
  },
  auth: AuthConfig,
): Hono {
  const app = new Hono();

  app.post('/', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, WipeRequest);
    if (body instanceof Response) return body;

    const [
      dailyMetrics,
      weeklyMetrics,
      sleepSessions,
      userTimezones,
      userProfile,
      dailyStressBurden,
      heartRateMinute,
      hrZoneHistory,
    ] = await Promise.all([
      stores.dailyMetrics.wipeAll(),
      stores.weeklyMetrics.wipeAll(),
      stores.sleepSessions.wipeAll(),
      stores.userTimezones.wipeAll(),
      stores.userProfile.wipeAll(),
      stores.dailyStressBurden.wipeAll(),
      stores.heartRateMinute.wipeAll(),
      stores.hrZoneHistory.wipeAll(),
    ]);

    return c.json({
      wiped: {
        dailyMetrics,
        weeklyMetrics,
        sleepSessions,
        userTimezones,
        userProfile,
        dailyStressBurden,
        heartRateMinute,
        hrZoneHistory,
      },
      serverNowMs: Date.now(),
    });
  });

  return app;
}
