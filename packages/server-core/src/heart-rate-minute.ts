import type { HeartRateMinuteWrite } from '@zykeco/sync-protocol';

export interface HeartRateMinuteStore {
  upsertBatch(rows: readonly HeartRateMinuteWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
