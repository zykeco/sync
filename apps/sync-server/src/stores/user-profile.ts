import type { UserProfileStore } from '@zykeco/server-core';
import type { UserProfileWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { userProfile } from '../db/schema.js';

export function createUserProfileStore(db: Db): UserProfileStore {
  return {
    async upsertBatch(rows: readonly UserProfileWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        name: r.name,
        birthDate: r.birthDate,
        height: r.height,
        weight: r.weight,
        biologicalGender: r.biologicalGender,
        maxHeartRate: r.maxHeartRate,
        maxHeartRateManually: r.maxHeartRateManually,
        restingHeartRate: r.restingHeartRate,
        vo2Max: r.vo2Max,
        heartRateZonesManually: r.heartRateZonesManually,
        hrZone1: r.hrZone1,
        hrZone2: r.hrZone2,
        hrZone3: r.hrZone3,
        hrZone4: r.hrZone4,
        hrZone5: r.hrZone5,
        trainingBackground: r.trainingBackground,
        typicalDay: r.typicalDay,
        sleepGoalMinutes: r.sleepGoalMinutes,
        dataRetentionLevel: r.dataRetentionLevel,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
      await db
        .insert(userProfile)
        .values(values)
        .onConflictDoUpdate({
          target: userProfile.id,
          set: {
            name: sql`excluded.name`,
            birthDate: sql`excluded.birth_date`,
            height: sql`excluded.height`,
            weight: sql`excluded.weight`,
            biologicalGender: sql`excluded.biological_gender`,
            maxHeartRate: sql`excluded.max_heart_rate`,
            maxHeartRateManually: sql`excluded.max_heart_rate_manually`,
            restingHeartRate: sql`excluded.resting_heart_rate`,
            vo2Max: sql`excluded.vo2_max`,
            heartRateZonesManually: sql`excluded.heart_rate_zones_manually`,
            hrZone1: sql`excluded.hr_zone_1`,
            hrZone2: sql`excluded.hr_zone_2`,
            hrZone3: sql`excluded.hr_zone_3`,
            hrZone4: sql`excluded.hr_zone_4`,
            hrZone5: sql`excluded.hr_zone_5`,
            trainingBackground: sql`excluded.training_background`,
            typicalDay: sql`excluded.typical_day`,
            sleepGoalMinutes: sql`excluded.sleep_goal_minutes`,
            dataRetentionLevel: sql`excluded.data_retention_level`,
            createdAt: sql`excluded.created_at`,
            updatedAt: sql`excluded.updated_at`,
          },
          where: sql`excluded.updated_at > ${userProfile.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(userProfile).where(inArray(userProfile.id, [...ids]));
      return [...ids];
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(userProfile);
      return result.rowsAffected;
    },
  };
}
