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
  /** Upserts rows by id. Returns the ids that were stored. */
  upsertBatch(rows: readonly DailyMetricWrite[], serverNowMs: number): Promise<number[]>;
  /** Hard-deletes rows by id. Missing ids are silent successes. Returns ids processed. */
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  fetchSince(opts: DailyMetricsListOptions): Promise<DailyMetricRow[]>;
  fetchRange(opts: DailyMetricsRangeOptions): Promise<DailyMetricRow[]>;
}
