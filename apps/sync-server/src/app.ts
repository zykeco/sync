import type { AuthConfig } from '@zykeco/server-core';
import { Hono } from 'hono';

import type { Db } from './db/client.js';
import type { Env } from './env.js';
import { restRoutes } from './rest/routes.js';
import { healthRoutes } from './routes/health.js';
import { mcpRoutes } from './routes/mcp.js';
import { recordsRoutes } from './routes/records.js';
import { sharingRoutes, type ChangeLimiter } from './routes/sharing.js';
import { wipeRoutes } from './routes/wipe.js';
import { createWriteGate, type WriteGate } from './sharing/gate.js';
import { readSharingPolicyOf } from './sharing/policy.js';
import { createRecordsStore } from './stores/records.js';

export interface BuildAppOptions {
  /** The write gate (default: a new one); tests pass their own to hold it. */
  gate?: WriteGate;
  /** The sharing change rate limit (default 30 an hour). */
  sharingLimiter?: ChangeLimiter;
}

export function buildApp(db: Db, env: Env, options: BuildAppOptions = {}): Hono {
  const auth: AuthConfig = { readSecret: env.readSecret, writeSecret: env.writeSecret };
  const app = new Hono();
  const gate = options.gate ?? createWriteGate();
  const manifest = async () => (await readSharingPolicyOf(db)).manifest;

  app.route('/v1/health', healthRoutes(db));

  const store = createRecordsStore(db);

  // Destructive wipe and the sharing policy are mounted on the more specific
  // paths; the generic collection routes only match
  // `/v1/sync/:collection/(batch|delete)`.
  app.route('/v1/sync/wipe', wipeRoutes(store, auth, gate));
  app.route(
    '/v1/sync/sharing',
    sharingRoutes({
      db,
      auth,
      gate,
      ...(options.sharingLimiter ? { limiter: options.sharingLimiter } : {}),
    }),
  );
  app.route('/v1/sync', recordsRoutes({ store, auth, gate, manifest }));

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
