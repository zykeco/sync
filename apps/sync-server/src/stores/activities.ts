import type { ActivitiesStore } from '@zykeco/server-core';
import type { ActivityWrite } from '@zykeco/sync-protocol';
import { inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { activities, activityHeartRate } from '../db/schema.js';

export function createActivitiesStore(db: Db): ActivitiesStore {
  return {
    async upsertBatch(rows: readonly ActivityWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        type: r.type,
        source: r.source,
        startedAtUtc: r.startedAtUtc,
        endedAtUtc: r.endedAtUtc,
        title: r.title,
        notes: r.notes,
        sRpe: r.sRpe,
        feelingBefore: r.feelingBefore,
        feelingAfter: r.feelingAfter,
        deviceId: r.deviceId,
        indoorOutdoor: r.indoorOutdoor,
        avgBpm: r.avgBpm,
        maxBpm: r.maxBpm,
        minBpm: r.minBpm,
        hrSampleCount: r.hrSampleCount,
        trimp: r.trimp,
        cardioLoad: r.cardioLoad,
        movementLoad: r.movementLoad,
        loadScore: r.loadScore,
        hrSpikes: r.hrSpikes,
        calories: r.calories,
        hrZoneDistribution: r.hrZoneDistribution,
        accelEnergyTotal: r.accelEnergyTotal,
        recoveryHrBpm: r.recoveryHrBpm,
        distanceMeters: r.distanceMeters,
        avgPaceSecPerKm: r.avgPaceSecPerKm,
        elevationGainMeters: r.elevationGainMeters,
        weatherTempCelsius: r.weatherTempCelsius,
        weatherHumidityPct: r.weatherHumidityPct,
        weatherCondition: r.weatherCondition,
        weatherWindSpeedMs: r.weatherWindSpeedMs,
        isDeleted: r.isDeleted,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
      await db
        .insert(activities)
        .values(values)
        .onConflictDoUpdate({
          target: activities.id,
          set: {
            type: sql`excluded.type`,
            source: sql`excluded.source`,
            startedAtUtc: sql`excluded.started_at_utc`,
            endedAtUtc: sql`excluded.ended_at_utc`,
            title: sql`excluded.title`,
            notes: sql`excluded.notes`,
            sRpe: sql`excluded.s_rpe`,
            feelingBefore: sql`excluded.feeling_before`,
            feelingAfter: sql`excluded.feeling_after`,
            deviceId: sql`excluded.device_id`,
            indoorOutdoor: sql`excluded.indoor_outdoor`,
            avgBpm: sql`excluded.avg_bpm`,
            maxBpm: sql`excluded.max_bpm`,
            minBpm: sql`excluded.min_bpm`,
            hrSampleCount: sql`excluded.hr_sample_count`,
            trimp: sql`excluded.trimp`,
            cardioLoad: sql`excluded.cardio_load`,
            movementLoad: sql`excluded.movement_load`,
            loadScore: sql`excluded.load_score`,
            hrSpikes: sql`excluded.hr_spikes`,
            calories: sql`excluded.calories`,
            hrZoneDistribution: sql`excluded.hr_zone_distribution`,
            accelEnergyTotal: sql`excluded.accel_energy_total`,
            recoveryHrBpm: sql`excluded.recovery_hr_bpm`,
            distanceMeters: sql`excluded.distance_meters`,
            avgPaceSecPerKm: sql`excluded.avg_pace_sec_per_km`,
            elevationGainMeters: sql`excluded.elevation_gain_meters`,
            weatherTempCelsius: sql`excluded.weather_temp_celsius`,
            weatherHumidityPct: sql`excluded.weather_humidity_pct`,
            weatherCondition: sql`excluded.weather_condition`,
            weatherWindSpeedMs: sql`excluded.weather_wind_speed_ms`,
            isDeleted: sql`excluded.is_deleted`,
            createdAt: sql`excluded.created_at`,
            updatedAt: sql`excluded.updated_at`,
          },
          where: sql`excluded.updated_at > ${activities.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      const idList = [...ids];
      // Explicitly delete each activity's HR series alongside the activity.
      // `activity_heart_rate` has no FK/cascade in the schema, and the mobile
      // client (by design) can't tombstone those rows individually — their push
      // cursor is the autoincrement id, which a deletedAt timestamp would poison
      // — so it hard-deletes them locally and relies on the server to remove the
      // already-synced copies. Without this they'd be orphaned forever and
      // reappear on a fresh pull/restore. Batched so both deletes are atomic.
      await db.batch([
        db.delete(activityHeartRate).where(inArray(activityHeartRate.activityId, idList)),
        db.delete(activities).where(inArray(activities.id, idList)),
      ]);
      return idList;
    },

    async wipeAll(): Promise<number> {
      const result = await db.delete(activities);
      return result.rowsAffected;
    },
  };
}
