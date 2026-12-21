import { sql } from 'drizzle-orm';
import { Hono } from 'hono';

import type { Db } from '../db/client.js';

/**
 * What this server supports beyond the base sync protocol, for the app to
 * decide what it can promise (an additive field, older apps ignore it):
 *
 * - `sharing`: `GET`/`PUT /v1/sync/sharing`, enforced on a change and on
 *   every write.
 * - `scoped_keys`: `API_KEYS` entries and MCP connections limited to groups.
 */
export const SERVER_FEATURES = ['sharing', 'scoped_keys'] as const;

export function healthRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    try {
      await db.run(sql`SELECT 1`);
      return c.json({ ok: true, features: [...SERVER_FEATURES] }, 200);
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'db unreachable' },
        503,
      );
    }
  });

  return app;
}
