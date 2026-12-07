import type { AuthConfig } from '@zykeco/server-core';
import { Hono } from 'hono';

import type { Db } from './db/client.js';
import type { Env } from './env.js';
import { restRoutes } from './rest/routes.js';
import { healthRoutes } from './routes/health.js';
import { mcpRoutes } from './routes/mcp.js';
import { recordsRoutes } from './routes/records.js';
import { wipeRoutes } from './routes/wipe.js';
import { createRecordsStore } from './stores/records.js';

export function buildApp(db: Db, env: Env): Hono {
  const auth: AuthConfig = { readSecret: env.readSecret, writeSecret: env.writeSecret };
  const app = new Hono();

  app.route('/v1/health', healthRoutes(db));

  const store = createRecordsStore(db);

  // Destructive wipe is mounted on the more specific path; the generic
  // collection routes only match `/v1/sync/:collection/(batch|delete)`.
  app.route('/v1/sync/wipe', wipeRoutes(store, auth));
  app.route('/v1/sync', recordsRoutes(store, auth));

  // The REST data API: `/v1/whoami`, `/v1/openapi.json`, `/v1/data/*`. Not
  // mounted at all when `REST_API_ENABLED=false`, so those paths answer 404.
  if (env.restApi) {
    app.route(
      '/',
      restRoutes({
        db,
        readSecret: env.readSecret,
        writeSecret: env.writeSecret,
        publicUrl: env.publicUrl,
        restApi: env.restApi,
      }),
    );
  }

  if (env.mcp) {
    const { mcp, discovery } = mcpRoutes({ db, env, mcp: env.mcp });
    app.route('/mcp', mcp);
    app.route('/', discovery);
  }

  return app;
}
