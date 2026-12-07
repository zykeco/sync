import { serve } from '@hono/node-server';

import { buildApp } from './app.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { loadEnv } from './env.js';
import { PRUNE_INTERVAL_MS, pruneTombstones } from './stores/change-feed.js';

const env = loadEnv();
const db = createDb(env.databaseUrl);

await runMigrations(db);

// Change feed tombstones are kept for 90 days: prune at start, then daily.
await pruneTombstones(db);
setInterval(() => {
  pruneTombstones(db).catch((err: unknown) => {
    console.error('zyke-sync: pruning the change feed tombstones failed', err);
  });
}, PRUNE_INTERVAL_MS).unref();

const app = buildApp(db, env);

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.info(`zyke-sync listening on http://localhost:${info.port}`);
});
