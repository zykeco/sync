import type { ActivityHeartRateWrite } from '@zykeco/sync-protocol';

export interface ActivityHeartRateStore {
  upsertBatch(rows: readonly ActivityHeartRateWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
