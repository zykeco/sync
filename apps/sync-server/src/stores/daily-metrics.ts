import type { DailyMetricsStore } from '@zykeco/server-core';
import type { DailyMetricWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { dailyMetrics } from '../db/schema.js';

export function createDailyMetricsStore(db: Db): DailyMetricsStore {
  return {
    async upsertBatch(rows: readonly DailyMetricWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        isoDate: r.isoDate,
        metricKey: r.metricKey,
        value: r.value,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
      await db
        .insert(dailyMetrics)
        .values(values)
        .onConflictDoUpdate({
          target: dailyMetrics.id,
          set: {
            isoDate: sql`excluded.iso_date`,
            metricKey: sql`excluded.metric_key`,
            value: sql`excluded.value`,
            createdAt: sql`excluded.created_at`,
            updatedAt: sql`excluded.updated_at`,
          },
          // LWW guard
          where: sql`excluded.updated_at > ${dailyMetrics.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(dailyMetrics).where(inArray(dailyMetrics.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(dailyMetrics);
      return result.rowsAffected;
    },
  };
}
