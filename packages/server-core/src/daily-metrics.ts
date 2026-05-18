import type { DailyMetricRow, DailyMetricWrite } from '@zykeco/sync-protocol';

export interface DailyMetricsListOptions {
  sinceMs: number;
  limit: number;
}

export interface DailyMetricsRangeOptions {
  fromIso: string;
  toIso: string;
  metricKey?: string;
  limit?: number;
}

export interface DailyMetricsStore {
  upsertBatch(rows: readonly DailyMetricWrite[], serverNowMs: number): Promise<number>;
  fetchSince(opts: DailyMetricsListOptions): Promise<DailyMetricRow[]>;
  fetchRange(opts: DailyMetricsRangeOptions): Promise<DailyMetricRow[]>;
}
