import type { WeeklyMetricsStore } from '@zykeco/server-core';
import type { WeeklyMetricWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { weeklyMetrics } from '../db/schema.js';

export function createWeeklyMetricsStore(db: Db): WeeklyMetricsStore {
  return {
    async upsertBatch(rows: readonly WeeklyMetricWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        weekStartIsoDate: r.weekStartIsoDate,
        metricKey: r.metricKey,
        value: r.value,
        metadata: r.metadata ?? null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
      await db
        .insert(weeklyMetrics)
        .values(values)
        .onConflictDoUpdate({
          target: weeklyMetrics.id,
          set: {
            weekStartIsoDate: sql`excluded.week_start_iso_date`,
            metricKey: sql`excluded.metric_key`,
            value: sql`excluded.value`,
            metadata: sql`excluded.metadata`,
            createdAt: sql`excluded.created_at`,
            updatedAt: sql`excluded.updated_at`,
          },
          where: sql`excluded.updated_at > ${weeklyMetrics.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(weeklyMetrics).where(inArray(weeklyMetrics.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(weeklyMetrics);
      return result.rowsAffected;
    },
  };
}
