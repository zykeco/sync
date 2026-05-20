import type { DailyStressBurdenStore } from '@zykeco/server-core';
import type { DailyStressBurdenWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { dailyStressBurden } from '../db/schema.js';

export function createDailyStressBurdenStore(db: Db): DailyStressBurdenStore {
  return {
    async upsertBatch(
      rows: readonly DailyStressBurdenWrite[],
      _serverNowMs: number,
    ): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        isoDate: r.isoDate,
        timezone: r.timezone,
        intervalsRelaxed: r.intervalsRelaxed,
        intervalsBalanced: r.intervalsBalanced,
        intervalsElevated: r.intervalsElevated,
        intervalsHigh: r.intervalsHigh,
        intervalsScored: r.intervalsScored,
        meanScore: r.meanScore,
        peakScore: r.peakScore,
        peakScoreUtc: r.peakScoreUtc,
        stressBurden: r.stressBurden,
        updatedAt: r.updatedAt,
      }));
      await db
        .insert(dailyStressBurden)
        .values(values)
        .onConflictDoUpdate({
          target: dailyStressBurden.id,
          set: {
            isoDate: sql`excluded.iso_date`,
            timezone: sql`excluded.timezone`,
            intervalsRelaxed: sql`excluded.intervals_relaxed`,
            intervalsBalanced: sql`excluded.intervals_balanced`,
            intervalsElevated: sql`excluded.intervals_elevated`,
            intervalsHigh: sql`excluded.intervals_high`,
            intervalsScored: sql`excluded.intervals_scored`,
            meanScore: sql`excluded.mean_score`,
            peakScore: sql`excluded.peak_score`,
            peakScoreUtc: sql`excluded.peak_score_utc`,
            stressBurden: sql`excluded.stress_burden`,
            updatedAt: sql`excluded.updated_at`,
          },
          where: sql`excluded.updated_at > ${dailyStressBurden.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(dailyStressBurden).where(inArray(dailyStressBurden.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(dailyStressBurden);
      return result.rowsAffected;
    },
  };
}
