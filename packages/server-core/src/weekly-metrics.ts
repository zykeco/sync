import type { WeeklyMetricRow, WeeklyMetricWrite } from '@zykeco/sync-protocol';

export interface WeeklyMetricsListOptions {
  sinceMs: number;
  limit: number;
}

export interface WeeklyMetricsRangeOptions {
  fromIso: string;
  toIso: string;
  metricKey?: string;
  limit?: number;
}

export interface WeeklyMetricsStore {
  upsertBatch(rows: readonly WeeklyMetricWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  fetchSince(opts: WeeklyMetricsListOptions): Promise<WeeklyMetricRow[]>;
  fetchRange(opts: WeeklyMetricsRangeOptions): Promise<WeeklyMetricRow[]>;
}
