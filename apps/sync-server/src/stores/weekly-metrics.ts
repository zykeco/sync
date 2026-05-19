import type {
  WeeklyMetricsListOptions,
  WeeklyMetricsRangeOptions,
  WeeklyMetricsStore,
} from '@zykeco/server-core';
import type { WeeklyMetricRow, WeeklyMetricWrite } from '@zykeco/sync-protocol';
import { and, asc, between, eq, gt, inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { weeklyMetrics } from '../db/schema.js';

export function createWeeklyMetricsStore(db: Db): WeeklyMetricsStore {
  return {
    async upsertBatch(rows: readonly WeeklyMetricWrite[], serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        weekStartIsoDate: r.weekStartIsoDate,
        metricKey: r.metricKey,
        value: r.value,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        receivedAt: serverNowMs,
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
            createdAt: sql`excluded.created_at`,
            updatedAt: sql`excluded.updated_at`,
            receivedAt: sql`excluded.received_at`,
          },
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(weeklyMetrics).where(inArray(weeklyMetrics.id, [...ids]));
      return [...ids];
    },

    async fetchSince({ sinceMs, limit }: WeeklyMetricsListOptions): Promise<WeeklyMetricRow[]> {
      return db
        .select()
        .from(weeklyMetrics)
        .where(gt(weeklyMetrics.receivedAt, sinceMs))
        .orderBy(asc(weeklyMetrics.receivedAt), asc(weeklyMetrics.id))
        .limit(limit);
    },

    async fetchRange({
      fromIso,
      toIso,
      metricKey,
      limit = 10_000,
    }: WeeklyMetricsRangeOptions): Promise<WeeklyMetricRow[]> {
      const dateClause = between(weeklyMetrics.weekStartIsoDate, fromIso, toIso);
      const where = metricKey
        ? and(dateClause, eq(weeklyMetrics.metricKey, metricKey))
        : dateClause;
      return db
        .select()
        .from(weeklyMetrics)
        .where(where)
        .orderBy(asc(weeklyMetrics.weekStartIsoDate), asc(weeklyMetrics.metricKey))
        .limit(limit);
    },
  };
}
