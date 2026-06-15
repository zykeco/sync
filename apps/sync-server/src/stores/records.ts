import type { RecordsStore } from '@zykeco/server-core';
import type { RecordWrite } from '@zykeco/sync-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { records } from '../db/schema.js';

export function createRecordsStore(db: Db): RecordsStore {
  return {
    async upsertBatch(
      collection: string,
      rows: readonly RecordWrite[],
      _serverNowMs: number,
    ): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        collection,
        id: r.id,
        updatedAt: r.updatedAt,
        payloadVersion: r.payloadVersion,
        payload: r.payload,
        attachment: r.attachment ?? null,
      }));
      await db
        .insert(records)
        .values(values)
        .onConflictDoUpdate({
          target: [records.collection, records.id],
          set: {
            updatedAt: sql`excluded.updated_at`,
            payloadVersion: sql`excluded.payload_version`,
            payload: sql`excluded.payload`,
            attachment: sql`excluded.attachment`,
          },
          // LWW guard — stale writes (older updatedAt) are ignored.
          where: sql`excluded.updated_at > ${records.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(collection: string, ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db
        .delete(records)
        .where(and(eq(records.collection, collection), inArray(records.id, [...ids])));
      return [...ids];
    },

    async wipeCollection(collection: string): Promise<number> {
      const result = await db.delete(records).where(eq(records.collection, collection));
      return result.rowsAffected;
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(records);
      return result.rowsAffected;
    },
  };
}
