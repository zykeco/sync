import { createDataRoutes, type Principal } from '@zykeco/data-api';

import type { Db } from '../db/client.js';
import type { RestApiEnv } from '../env.js';
import { createRestAuthorize } from './authorize.js';

export interface RestRoutesDeps {
  db: Db;
  readSecret: string;
  writeSecret: string;
  publicUrl: string | null;
  restApi: RestApiEnv;
}

/**
 * The REST data API of `@zykeco/data-api`: `/v1/whoami`, `/v1/openapi.json`
 * and `/v1/data/*`, over the server's one `records` store. Mount at the root;
 * it claims no other path. No webhooks: those are a Zyke Cloud feature.
 *
 * The store carries the change feed (drizzle/0003) and the read indexes of
 * the typed lists (`runMigrations`), so every route reads through an index.
 */
export function restRoutes(deps: RestRoutesDeps) {
  return createDataRoutes<Principal>({
    server: 'self-hosted',
    authorize: createRestAuthorize({
      readSecret: deps.readSecret,
      writeSecret: deps.writeSecret,
      apiKeys: deps.restApi.apiKeys,
    }),
    openStore: () => deps.db.$client,
    ...(deps.publicUrl !== null ? { publicUrl: deps.publicUrl } : {}),
    openApiWebhooks: false,
  });
}
