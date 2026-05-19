import { serve } from '@hono/node-server';
import type { AuthConfig } from '@zykeco/server-core';
import { Hono } from 'hono';

import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { loadEnv } from './env.js';
import { dailyMetricsRoutes } from './routes/daily-metrics.js';
import { healthRoutes } from './routes/health.js';
import { sleepSessionsRoutes } from './routes/sleep-sessions.js';
import { weeklyMetricsRoutes } from './routes/weekly-metrics.js';
import { wipeRoutes } from './routes/wipe.js';
import { createDailyMetricsStore } from './stores/daily-metrics.js';
import { createSleepSessionsStore } from './stores/sleep-sessions.js';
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

app.route('/v1/sync/daily-metrics', dailyMetricsRoutes(dailyMetricsStore, auth));
app.route('/v1/sync/weekly-metrics', weeklyMetricsRoutes(weeklyMetricsStore, auth));
app.route('/v1/sync/sleep-sessions', sleepSessionsRoutes(sleepSessionsStore, auth));
app.route(
  '/v1/sync/wipe',
  wipeRoutes(
    {
      dailyMetrics: dailyMetricsStore,
      weeklyMetrics: weeklyMetricsStore,
      sleepSessions: sleepSessionsStore,
    },
    auth,
  ),
);

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.info(`zyke-sync listening on http://localhost:${info.port}`);
});
