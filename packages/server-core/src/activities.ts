import type { ActivityWrite } from '@zykeco/sync-protocol';

export interface ActivitiesStore {
  upsertBatch(rows: readonly ActivityWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
