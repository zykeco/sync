import type { ActivityHeartRateStore } from '@zykeco/server-core';
import type { ActivityHeartRateWrite } from '@zykeco/sync-protocol';
import { inArray } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { activityHeartRate } from '../db/schema.js';

export function createActivityHeartRateStore(db: Db): ActivityHeartRateStore {
  return {
    async upsertBatch(
      rows: readonly ActivityHeartRateWrite[],
      _serverNowMs: number,
    ): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        activityId: r.activityId,
        offsetMs: r.offsetMs,
        bpm: r.bpm,
      }));
      await db.insert(activityHeartRate).values(values).onConflictDoNothing();
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(activityHeartRate).where(inArray(activityHeartRate.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(activityHeartRate);
      return result.rowsAffected;
    },
  };
}
