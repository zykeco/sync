import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DATA_API_INDEXES } from '@zykeco/data-api';
import { migrate } from 'drizzle-orm/libsql/migrator';

import type { Db } from './client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = path.resolve(here, '../../drizzle');

/**
 * Applies the Drizzle migrations, then the read indexes of the REST data API's
 * typed lists (`DATA_API_INDEXES` of `@zykeco/data-api`). Those are partial
 * indexes generated from the read layer's own sort expressions, so they come
 * from the installed package rather than a migration file: idempotent
 * `CREATE INDEX IF NOT EXISTS`, run on every migrate and every start.
 */
export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  await db.$client.batch([...DATA_API_INDEXES], 'write');
}
