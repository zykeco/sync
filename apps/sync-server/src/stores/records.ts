import {
  CHANGE_FEED_WIPE_BEGIN,
  CHANGE_FEED_WIPE_END,
  type RecordsStore,
} from '@zykeco/server-core';
import type { RecordId, RecordWrite } from '@zykeco/sync-protocol';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { records } from '../db/schema.js';

export function createRecordsStore(db: Db): RecordsStore {
  return {
    async upsertBatch(
      collection: string,
      rows: readonly RecordWrite[],
      serverNowMs: number,
    ): Promise<RecordId[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        collection,
        id: r.id,
        updatedAt: r.updatedAt,
        payloadVersion: r.payloadVersion,
        payload: r.payload,
        attachment: r.attachment ?? null,
        syncedAt: serverNowMs,
      }));
      // RETURNING reflects rows actually inserted/updated. A row the LWW guard
      // skips (the conflict WHERE is false) is a no-op and is NOT returned, so
      // `stored` reports only what was persisted — never stale writes echoed back.
      const written = await db
        .insert(records)
        .values(values)
        .onConflictDoUpdate({
          target: [records.collection, records.id],
          set: {
            updatedAt: sql`excluded.updated_at`,
            payloadVersion: sql`excluded.payload_version`,
            payload: sql`excluded.payload`,
            attachment: sql`excluded.attachment`,
            syncedAt: sql`excluded.synced_at`,
          },
          // LWW guard — stale writes (older updatedAt) are ignored.
          where: sql`excluded.updated_at > ${records.updatedAt}`,
        })
        .returning({ id: records.id });
      return written.map((r) => r.id);
    },

    async deleteBatch(collection: string, ids: readonly RecordId[]): Promise<RecordId[]> {
      if (ids.length === 0) return [];
      // RETURNING reports the ids that actually existed and were removed —
      // ids with no matching row are silently absent rather than echoed back.
      const deleted = await db
        .delete(records)
        .where(and(eq(records.collection, collection), inArray(records.id, [...ids])))
        .returning({ id: records.id });
      return deleted.map((r) => r.id);
    },

    async wipeAll(): Promise<number> {
      // One write batch with the change feed's wipe statements: no tombstone per
      // deleted row, the old tombstones cleared, and a new epoch, so a reader
      // holding a cursor from before the wipe knows to start over. A batch, not
      // an interactive transaction: for a local `file:` database libsql detaches
      // the connection for an interactive transaction (an in-memory store would
      // continue on a fresh empty database, and a concurrent write would fail
      // with SQLITE_BUSY instead of waiting).
      const results = await db.$client.batch(
        [...CHANGE_FEED_WIPE_BEGIN, 'DELETE FROM records', ...CHANGE_FEED_WIPE_END],
        'write',
      );
      return results[CHANGE_FEED_WIPE_BEGIN.length]?.rowsAffected ?? 0;
    },
  };
}
