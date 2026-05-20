import type { UserTimezonesStore } from '@zykeco/server-core';
import type { UserTimezoneWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { userTimezones } from '../db/schema.js';

export function createUserTimezonesStore(db: Db): UserTimezonesStore {
  return {
    async upsertBatch(rows: readonly UserTimezoneWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        timezone: r.timezone,
        type: r.type,
        utcOffsetMinutes: r.utcOffsetMinutes,
        effectiveFrom: r.effectiveFrom,
      }));
      await db
        .insert(userTimezones)
        .values(values)
        .onConflictDoUpdate({
          target: userTimezones.id,
          set: {
            timezone: sql`excluded.timezone`,
            type: sql`excluded.type`,
            utcOffsetMinutes: sql`excluded.utc_offset_minutes`,
            effectiveFrom: sql`excluded.effective_from`,
          },
          // LWW on effectiveFrom (table is append-only; no updatedAt)
          where: sql`excluded.effective_from > ${userTimezones.effectiveFrom}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(userTimezones).where(inArray(userTimezones.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(userTimezones);
      return result.rowsAffected;
    },
  };
}
