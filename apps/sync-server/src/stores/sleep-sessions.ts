import type { SleepSessionsStore } from '@zykeco/server-core';
import type { SleepSessionWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { sleepSessions } from '../db/schema.js';

export function createSleepSessionsStore(db: Db): SleepSessionsStore {
  return {
    async upsertBatch(rows: readonly SleepSessionWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        isoDate: r.isoDate,
        updatedAt: r.updatedAt,
        payloadVersion: r.payloadVersion,
        payload: r.payload,
      }));
      await db
        .insert(sleepSessions)
        .values(values)
        .onConflictDoUpdate({
          target: sleepSessions.id,
          set: {
            isoDate: sql`excluded.iso_date`,
            updatedAt: sql`excluded.updated_at`,
            payloadVersion: sql`excluded.payload_version`,
            payload: sql`excluded.payload`,
          },
          where: sql`excluded.updated_at > ${sleepSessions.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(sleepSessions).where(inArray(sleepSessions.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(sleepSessions);
      return result.rowsAffected;
    },
  };
}
