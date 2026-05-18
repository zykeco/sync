import type { SleepSessionRow, SleepSessionType, SleepSessionWrite } from '@zykeco/sync-protocol';

export interface SleepSessionsListOptions {
  sinceMs: number;
  limit: number;
}

export interface SleepSessionsRangeOptions {
  fromIso: string;
  toIso: string;
  type?: SleepSessionType;
  limit?: number;
}

export interface SleepSessionsStore {
  upsertBatch(rows: readonly SleepSessionWrite[], serverNowMs: number): Promise<number>;
  fetchSince(opts: SleepSessionsListOptions): Promise<SleepSessionRow[]>;
  fetchRange(opts: SleepSessionsRangeOptions): Promise<SleepSessionRow[]>;
}
