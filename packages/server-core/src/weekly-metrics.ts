import type { WeeklyMetricWrite } from '@zykeco/sync-protocol';

export interface WeeklyMetricsStore {
  upsertBatch(rows: readonly WeeklyMetricWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
