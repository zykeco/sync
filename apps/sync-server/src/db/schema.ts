import { sql } from 'drizzle-orm';
import {
  blob,
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const blobs = sqliteTable('blobs', {
  id: text('id').primaryKey(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  bytes: blob('bytes', { mode: 'buffer' }).notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const dailyMetrics = sqliteTable(
  'daily_metrics',
  {
    // Client-generated integer id; not autoincremented.
    id: integer('id').primaryKey({ autoIncrement: false }),
    isoDate: text('iso_date').notNull(),
    metricKey: text('metric_key').notNull(),
    value: real('value').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    naturalKey: uniqueIndex('dm_natural_key_idx').on(t.isoDate, t.metricKey),
  }),
);

export const weeklyMetrics = sqliteTable(
  'weekly_metrics',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    weekStartIsoDate: text('week_start_iso_date').notNull(),
    metricKey: text('metric_key').notNull(),
    value: real('value').notNull(),
    metadata: text('metadata', { mode: 'json' }),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    naturalKey: uniqueIndex('wm_natural_key_idx').on(t.weekStartIsoDate, t.metricKey),
  }),
);

export const sleepSessions = sqliteTable('sleep_sessions', {
  id: integer('id').primaryKey({ autoIncrement: false }),
  isoDate: text('iso_date').notNull(),
  updatedAt: integer('updated_at').notNull(),
  payloadVersion: integer('payload_version').notNull().default(1),
  payload: text('payload', { mode: 'json' }).notNull(),
});

export const userTimezones = sqliteTable(
  'user_timezones',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    timezone: text('timezone').notNull(),
    type: text('type').notNull(),
    utcOffsetMinutes: integer('utc_offset_minutes').notNull(),
    effectiveFrom: integer('effective_from').notNull(),
  },
  (t) => ({
    effectiveFromIdx: index('user_tz_effective_from_idx').on(t.effectiveFrom),
  }),
);

export const userProfile = sqliteTable(
  'user_profile',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    name: text('name').notNull(),
    birthDate: text('birth_date').notNull(),
    height: real('height').notNull(),
    weight: real('weight').notNull(),
    biologicalGender: text('biological_gender').notNull(),
    maxHeartRate: integer('max_heart_rate'),
    maxHeartRateManually: integer('max_heart_rate_manually'),
    restingHeartRate: integer('resting_heart_rate'),
    vo2Max: real('vo2_max'),
    heartRateZonesManually: integer('heart_rate_zones_manually'),
    hrZone1: integer('hr_zone_1'),
    hrZone2: integer('hr_zone_2'),
    hrZone3: integer('hr_zone_3'),
    hrZone4: integer('hr_zone_4'),
    hrZone5: integer('hr_zone_5'),
    trainingBackground: text('training_background'),
    typicalDay: text('typical_day'),
    sleepGoalMinutes: integer('sleep_goal_minutes'),
    dataRetentionLevel: text('data_retention_level'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    singleton: check('user_profile_singleton', sql`${t.id} = 1`),
  }),
);

export const dailyStressBurden = sqliteTable(
  'daily_stress_burden',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    isoDate: text('iso_date').notNull(),
    timezone: text('timezone').notNull(),
    intervalsRelaxed: integer('intervals_relaxed').notNull(),
    intervalsBalanced: integer('intervals_balanced').notNull(),
    intervalsElevated: integer('intervals_elevated').notNull(),
    intervalsHigh: integer('intervals_high').notNull(),
    intervalsScored: integer('intervals_scored').notNull(),
    meanScore: real('mean_score').notNull(),
    peakScore: real('peak_score').notNull(),
    peakScoreUtc: integer('peak_score_utc').notNull(),
    stressBurden: real('stress_burden').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    isoDateIdx: uniqueIndex('dsb_unique_date_idx').on(t.isoDate),
  }),
);

export const heartRateMinute = sqliteTable(
  'heart_rate_minute',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    minuteStartUtc: integer('minute_start_utc').notNull(),
    bpmMean: real('bpm_mean').notNull(),
    bpmMin: integer('bpm_min').notNull(),
    bpmMax: integer('bpm_max').notNull(),
    sampleCount: integer('sample_count').notNull(),
    deviceId: integer('device_id').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    minuteIdx: index('hrm_minute_idx').on(t.minuteStartUtc),
    uniqueMinutePerDevice: uniqueIndex('hrm_unique_minute_per_device_idx').on(
      t.minuteStartUtc,
      t.deviceId,
    ),
    deviceUpdatedIdx: index('hrm_device_updated_idx').on(t.deviceId, t.updatedAt),
  }),
);

export const hrZoneHistory = sqliteTable(
  'hr_zone_history',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    effectiveFromIsoDate: text('effective_from_iso_date').notNull(),
    zone1: integer('zone1').notNull(),
    zone2: integer('zone2').notNull(),
    zone3: integer('zone3').notNull(),
    zone4: integer('zone4').notNull(),
    zone5: integer('zone5').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    uniqueEffective: uniqueIndex('hrzh_unique_effective_idx').on(t.effectiveFromIsoDate),
  }),
);
