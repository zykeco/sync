import type {
  DailyMetricsListOptions,
  DailyMetricsRangeOptions,
  DailyMetricsStore,
} from '@zykeco/server-core';
import type { DailyMetricRow, DailyMetricWrite } from '@zykeco/sync-protocol';
import { and, asc, between, eq, gt, inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { dailyMetrics } from '../db/schema.js';

export function createDailyMetricsStore(db: Db): DailyMetricsStore {
  return {
    async upsertBatch(rows: readonly DailyMetricWrite[], serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        isoDate: r.isoDate,
        metricKey: r.metricKey,
        value: r.value,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        receivedAt: serverNowMs,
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
            receivedAt: sql`excluded.received_at`,
          },
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(dailyMetrics).where(inArray(dailyMetrics.id, [...ids]));
      return [...ids];
    },

    async fetchSince({ sinceMs, limit }: DailyMetricsListOptions): Promise<DailyMetricRow[]> {
      return db
        .select()
        .from(dailyMetrics)
        .where(gt(dailyMetrics.receivedAt, sinceMs))
        .orderBy(asc(dailyMetrics.receivedAt), asc(dailyMetrics.id))
        .limit(limit);
    },

    async fetchRange({
      fromIso,
      toIso,
      metricKey,
      limit = 10_000,
    }: DailyMetricsRangeOptions): Promise<DailyMetricRow[]> {
      const dateClause = between(dailyMetrics.isoDate, fromIso, toIso);
      const where = metricKey ? and(dateClause, eq(dailyMetrics.metricKey, metricKey)) : dateClause;
      return db
        .select()
        .from(dailyMetrics)
        .where(where)
        .orderBy(asc(dailyMetrics.isoDate), asc(dailyMetrics.metricKey))
        .limit(limit);
    },
  };
}
