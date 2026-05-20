import type { UserTimezoneWrite } from '@zykeco/sync-protocol';

export interface UserTimezonesStore {
  upsertBatch(rows: readonly UserTimezoneWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
