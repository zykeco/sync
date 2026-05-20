import type { UserProfileWrite } from '@zykeco/sync-protocol';

export interface UserProfileStore {
  upsertBatch(rows: readonly UserProfileWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
