import type {
  DailyMetricsListOptions,
  DailyMetricsRangeOptions,
  DailyMetricsStore,
} from '@zykeco/server-core';
import type { DailyMetricRow, DailyMetricWrite } from '@zykeco/sync-protocol';
import { and, asc, between, eq, gt, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { dailyMetrics } from '../db/schema.js';

export function createDailyMetricsStore(db: Db): DailyMetricsStore {
  return {
    async upsertBatch(rows: readonly DailyMetricWrite[], serverNowMs: number): Promise<number> {
      if (rows.length === 0) return 0;
      const values = rows.map((r) => ({
        isoDate: r.isoDate,
        metricKey: r.metricKey,
        value: r.value,
        createdAtMs: r.createdAtMs,
        updatedAtMs: r.updatedAtMs,
        receivedAtMs: serverNowMs,
      }));
      await db
        .insert(dailyMetrics)
        .values(values)
        .onConflictDoUpdate({
          target: [dailyMetrics.isoDate, dailyMetrics.metricKey],
          set: {
            value: sql`excluded.value`,
            createdAtMs: sql`excluded.created_at_ms`,
            updatedAtMs: sql`excluded.updated_at_ms`,
            receivedAtMs: sql`excluded.received_at_ms`,
          },
        });
      return rows.length;
    },

    async fetchSince({ sinceMs, limit }: DailyMetricsListOptions): Promise<DailyMetricRow[]> {
      return db
        .select()
        .from(dailyMetrics)
        .where(gt(dailyMetrics.receivedAtMs, sinceMs))
        .orderBy(
          asc(dailyMetrics.receivedAtMs),
          asc(dailyMetrics.isoDate),
          asc(dailyMetrics.metricKey),
        )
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
