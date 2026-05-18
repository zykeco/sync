import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { loadEnv } from './env.js';
import { createDb } from './db/client.js';

const env = loadEnv();
const _db = createDb(env.databaseUrl);

const app = new Hono();

app.get('/v1/health', (c) => c.json({ ok: true }));

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`zyke-sync listening on http://localhost:${info.port}`);
});
