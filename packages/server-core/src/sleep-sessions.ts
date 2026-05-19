import type { SleepSessionWrite } from '@zykeco/sync-protocol';

export interface SleepSessionsStore {
  upsertBatch(rows: readonly SleepSessionWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
