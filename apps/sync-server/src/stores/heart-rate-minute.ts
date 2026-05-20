import type { HeartRateMinuteStore } from '@zykeco/server-core';
import type { HeartRateMinuteWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { heartRateMinute } from '../db/schema.js';

export function createHeartRateMinuteStore(db: Db): HeartRateMinuteStore {
  return {
    async upsertBatch(
      rows: readonly HeartRateMinuteWrite[],
      _serverNowMs: number,
    ): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        minuteStartUtc: r.minuteStartUtc,
        bpmMean: r.bpmMean,
        bpmMin: r.bpmMin,
        bpmMax: r.bpmMax,
        sampleCount: r.sampleCount,
        deviceId: r.deviceId,
        updatedAt: r.updatedAt,
      }));
      await db
        .insert(heartRateMinute)
        .values(values)
        .onConflictDoUpdate({
          target: heartRateMinute.id,
          set: {
            minuteStartUtc: sql`excluded.minute_start_utc`,
            bpmMean: sql`excluded.bpm_mean`,
            bpmMin: sql`excluded.bpm_min`,
            bpmMax: sql`excluded.bpm_max`,
            sampleCount: sql`excluded.sample_count`,
            deviceId: sql`excluded.device_id`,
            updatedAt: sql`excluded.updated_at`,
          },
          where: sql`excluded.updated_at > ${heartRateMinute.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(heartRateMinute).where(inArray(heartRateMinute.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(heartRateMinute);
      return result.rowsAffected;
    },
  };
}
