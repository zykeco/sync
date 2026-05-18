import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import * as schema from './schema.js';

export type Db = ReturnType<typeof createDb>;

export function createDb(databaseUrl: string) {
  const client = createClient({ url: databaseUrl });
  return drizzle(client, { schema });
}
