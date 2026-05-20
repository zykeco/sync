import { serve } from '@hono/node-server';
import type { AuthConfig } from '@zykeco/server-core';
import { Hono } from 'hono';

import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { loadEnv } from './env.js';
import { dailyMetricsRoutes } from './routes/daily-metrics.js';
import { dailyStressBurdenRoutes } from './routes/daily-stress-burden.js';
import { healthRoutes } from './routes/health.js';
import { heartRateMinuteRoutes } from './routes/heart-rate-minute.js';
import { hrZoneHistoryRoutes } from './routes/hr-zone-history.js';
import { sleepSessionsRoutes } from './routes/sleep-sessions.js';
import { userProfileRoutes } from './routes/user-profile.js';
import { userTimezonesRoutes } from './routes/user-timezones.js';
import { weeklyMetricsRoutes } from './routes/weekly-metrics.js';
import { wipeRoutes } from './routes/wipe.js';
import { createDailyMetricsStore } from './stores/daily-metrics.js';
import { createDailyStressBurdenStore } from './stores/daily-stress-burden.js';
import { createHeartRateMinuteStore } from './stores/heart-rate-minute.js';
import { createHrZoneHistoryStore } from './stores/hr-zone-history.js';
import { createSleepSessionsStore } from './stores/sleep-sessions.js';
import { createUserProfileStore } from './stores/user-profile.js';
import { createUserTimezonesStore } from './stores/user-timezones.js';
import { createWeeklyMetricsStore } from './stores/weekly-metrics.js';

const env = loadEnv();
const db = createDb(env.databaseUrl);

await runMigrations(db);

const auth: AuthConfig = { readSecret: env.readSecret, writeSecret: env.writeSecret };

const app = new Hono();

app.route('/v1/health', healthRoutes(db));

const dailyMetricsStore = createDailyMetricsStore(db);
const weeklyMetricsStore = createWeeklyMetricsStore(db);
const sleepSessionsStore = createSleepSessionsStore(db);
const userTimezonesStore = createUserTimezonesStore(db);
const userProfileStore = createUserProfileStore(db);
const dailyStressBurdenStore = createDailyStressBurdenStore(db);
const heartRateMinuteStore = createHeartRateMinuteStore(db);
const hrZoneHistoryStore = createHrZoneHistoryStore(db);

app.route('/v1/sync/daily-metrics', dailyMetricsRoutes(dailyMetricsStore, auth));
app.route('/v1/sync/weekly-metrics', weeklyMetricsRoutes(weeklyMetricsStore, auth));
app.route('/v1/sync/sleep-sessions', sleepSessionsRoutes(sleepSessionsStore, auth));
app.route('/v1/sync/user-timezones', userTimezonesRoutes(userTimezonesStore, auth));
app.route('/v1/sync/user-profile', userProfileRoutes(userProfileStore, auth));
app.route('/v1/sync/daily-stress-burden', dailyStressBurdenRoutes(dailyStressBurdenStore, auth));
app.route('/v1/sync/heart-rate-minute', heartRateMinuteRoutes(heartRateMinuteStore, auth));
app.route('/v1/sync/hr-zone-history', hrZoneHistoryRoutes(hrZoneHistoryStore, auth));
app.route(
  '/v1/sync/wipe',
  wipeRoutes(
    {
      dailyMetrics: dailyMetricsStore,
      weeklyMetrics: weeklyMetricsStore,
      sleepSessions: sleepSessionsStore,
      userTimezones: userTimezonesStore,
      userProfile: userProfileStore,
      dailyStressBurden: dailyStressBurdenStore,
      heartRateMinute: heartRateMinuteStore,
      hrZoneHistory: hrZoneHistoryStore,
    },
    auth,
  ),
);

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.info(`zyke-sync listening on http://localhost:${info.port}`);
});
