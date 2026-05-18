import { sql } from 'drizzle-orm';
import {
  blob,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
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
    isoDate: text('iso_date').notNull(),
    metricKey: text('metric_key').notNull(),
    value: real('value').notNull(),
    createdAtMs: integer('created_at_ms').notNull(),
    updatedAtMs: integer('updated_at_ms').notNull(),
    receivedAtMs: integer('received_at_ms').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.isoDate, t.metricKey] }),
    receivedAtIdx: index('dm_received_at_idx').on(t.receivedAtMs),
    metricDateIdx: index('dm_metric_date_idx').on(t.metricKey, t.isoDate),
  }),
);

export const weeklyMetrics = sqliteTable(
  'weekly_metrics',
  {
    weekStartIsoDate: text('week_start_iso_date').notNull(),
    metricKey: text('metric_key').notNull(),
    value: real('value').notNull(),
    createdAtMs: integer('created_at_ms').notNull(),
    updatedAtMs: integer('updated_at_ms').notNull(),
    receivedAtMs: integer('received_at_ms').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.weekStartIsoDate, t.metricKey] }),
    receivedAtIdx: index('wm_received_at_idx').on(t.receivedAtMs),
    metricWeekIdx: index('wm_metric_week_idx').on(t.metricKey, t.weekStartIsoDate),
  }),
);

export const sleepSessions = sqliteTable(
  'sleep_sessions',
  {
    type: text('type', { enum: ['night', 'nap'] }).notNull(),
    isoDate: text('iso_date').notNull(),
    sleepOnsetS: integer('sleep_onset_s').notNull(),
    wakeTimeS: integer('wake_time_s').notNull(),
    totalInBedS: integer('total_in_bed_s').notNull(),
    totalSleepS: integer('total_sleep_s').notNull(),
    wasoS: integer('waso_s').notNull(),
    sleepEfficiency: real('sleep_efficiency').notNull(),
    restorativeSleepS: integer('restorative_sleep_s').notNull().default(0),
    cyclesJson: text('cycles_json', { mode: 'json' }).notNull(),
    binaryModelVersion: text('binary_model_version'),
    stagesModelVersion: text('stages_model_version'),
    isManual: integer('is_manual').notNull().default(0),
    sleepDeficitS: integer('sleep_deficit_s'),
    sleepConsistencyPct: integer('sleep_consistency_pct'),
    sleepStressBurden: real('sleep_stress_burden'),
    sleepScore: integer('sleep_score'),
    sleepScoreConfidence: text('sleep_score_confidence', {
      enum: ['building', 'early', 'maturing', 'mature'],
    }),
    sleepScoreActiveComponentsJson: text('sleep_score_active_components_json', { mode: 'json' }),
    sleepScoreValidNights: integer('sleep_score_valid_nights'),
    createdAtMs: integer('created_at_ms').notNull(),
    updatedAtMs: integer('updated_at_ms').notNull(),
    receivedAtMs: integer('received_at_ms').notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.type, t.isoDate] }),
    receivedAtIdx: index('ss_received_at_idx').on(t.receivedAtMs),
    isoDateIdx: index('ss_iso_date_idx').on(t.isoDate),
    efficiencyRange: check(
      'ss_efficiency_range',
      sql`${t.sleepEfficiency} >= 0 AND ${t.sleepEfficiency} <= 1`,
    ),
    durationsNonneg: check(
      'ss_durations_nonneg',
      sql`${t.totalInBedS} >= 0 AND ${t.totalSleepS} >= 0 AND ${t.wasoS} >= 0`,
    ),
    wakeAfterOnset: check('ss_wake_after_onset', sql`${t.wakeTimeS} >= ${t.sleepOnsetS}`),
    isManualBool: check('ss_is_manual_bool', sql`${t.isManual} IN (0, 1)`),
  }),
);
