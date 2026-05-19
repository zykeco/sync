import type { DailyMetricWrite } from '@zykeco/sync-protocol';

export interface DailyMetricsStore {
  /** Upserts rows by id (LWW on updatedAt). Returns the ids that were stored. */
  upsertBatch(rows: readonly DailyMetricWrite[], serverNowMs: number): Promise<number[]>;
  /** Hard-deletes rows by id. Missing ids are silent successes. Returns ids processed. */
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  /** Hard-deletes every row in the namespace. Returns the count deleted. */
  wipeAll(): Promise<number>;
}
