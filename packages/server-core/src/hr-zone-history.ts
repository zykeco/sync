import type { HrZoneHistoryWrite } from '@zykeco/sync-protocol';

export interface HrZoneHistoryStore {
  upsertBatch(rows: readonly HrZoneHistoryWrite[], serverNowMs: number): Promise<number[]>;
  deleteBatch(ids: readonly number[]): Promise<number[]>;
  wipeAll(): Promise<number>;
}
