import type { DailyStressBurdenWrite } from '@zykeco/sync-protocol';

export interface DailyStressBurdenStore {
  upsertBatch(rows: readonly DailyStressBurdenWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
