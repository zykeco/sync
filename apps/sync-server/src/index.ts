import { serve } from '@hono/node-server';

import { buildApp } from './app.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { loadEnv } from './env.js';

const env = loadEnv();
const db = createDb(env.databaseUrl);

await runMigrations(db);

const app = buildApp(db, env);

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.info(`zyke-sync listening on http://localhost:${info.port}`);
});
