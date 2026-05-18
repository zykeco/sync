import type {
  WeeklyMetricsListOptions,
  WeeklyMetricsRangeOptions,
  WeeklyMetricsStore,
} from '@zykeco/server-core';
import type { WeeklyMetricRow, WeeklyMetricWrite } from '@zykeco/sync-protocol';
import { and, asc, between, eq, gt, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { weeklyMetrics } from '../db/schema.js';

export function createWeeklyMetricsStore(db: Db): WeeklyMetricsStore {
  return {
    async upsertBatch(rows: readonly WeeklyMetricWrite[], serverNowMs: number): Promise<number> {
      if (rows.length === 0) return 0;
      const values = rows.map((r) => ({
        weekStartIsoDate: r.weekStartIsoDate,
        metricKey: r.metricKey,
        value: r.value,
        createdAtMs: r.createdAtMs,
        updatedAtMs: r.updatedAtMs,
        receivedAtMs: serverNowMs,
      }));
      await db
        .insert(weeklyMetrics)
        .values(values)
        .onConflictDoUpdate({
          target: [weeklyMetrics.weekStartIsoDate, weeklyMetrics.metricKey],
          set: {
            value: sql`excluded.value`,
            createdAtMs: sql`excluded.created_at_ms`,
            updatedAtMs: sql`excluded.updated_at_ms`,
            receivedAtMs: sql`excluded.received_at_ms`,
          },
        });
      return rows.length;
    },

    async fetchSince({ sinceMs, limit }: WeeklyMetricsListOptions): Promise<WeeklyMetricRow[]> {
      return db
        .select()
        .from(weeklyMetrics)
        .where(gt(weeklyMetrics.receivedAtMs, sinceMs))
        .orderBy(
          asc(weeklyMetrics.receivedAtMs),
          asc(weeklyMetrics.weekStartIsoDate),
          asc(weeklyMetrics.metricKey),
        )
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
