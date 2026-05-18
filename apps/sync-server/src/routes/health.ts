import { sql } from 'drizzle-orm';
import { Hono } from 'hono';

import type { Db } from '../db/client.js';

export function healthRoutes(db: Db): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    try {
      await db.run(sql`SELECT 1`);
      return c.json({ ok: true }, 200);
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : 'db unreachable' },
        503,
      );
    }
  });

  return app;
}
