import type { HrZoneHistoryStore } from '@zykeco/server-core';
import type { HrZoneHistoryWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { hrZoneHistory } from '../db/schema.js';

export function createHrZoneHistoryStore(db: Db): HrZoneHistoryStore {
  return {
    async upsertBatch(
      rows: readonly HrZoneHistoryWrite[],
      _serverNowMs: number,
    ): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        effectiveFromIsoDate: r.effectiveFromIsoDate,
        zone1: r.zone1,
        zone2: r.zone2,
        zone3: r.zone3,
        zone4: r.zone4,
        zone5: r.zone5,
        createdAt: r.createdAt,
      }));
      await db
        .insert(hrZoneHistory)
        .values(values)
        .onConflictDoUpdate({
          target: hrZoneHistory.id,
          set: {
            effectiveFromIsoDate: sql`excluded.effective_from_iso_date`,
            zone1: sql`excluded.zone1`,
            zone2: sql`excluded.zone2`,
            zone3: sql`excluded.zone3`,
            zone4: sql`excluded.zone4`,
            zone5: sql`excluded.zone5`,
            createdAt: sql`excluded.created_at`,
          },
          // LWW on createdAt (table is append-only; no updatedAt)
          where: sql`excluded.created_at > ${hrZoneHistory.createdAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(hrZoneHistory).where(inArray(hrZoneHistory.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(hrZoneHistory);
      return result.rowsAffected;
    },
  };
}
