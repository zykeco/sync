import { blob, index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
    id: text('id').primaryKey(),
    isoDate: text('iso_date').notNull(),
    updatedAtMs: integer('updated_at_ms').notNull(),
    deletedAtMs: integer('deleted_at_ms'),
    receivedAtMs: integer('received_at_ms').notNull(),
    payloadVersion: integer('payload_version').notNull().default(1),
    payload: text('payload', { mode: 'json' }).notNull(),
  },
  (t) => ({
    isoDateIdx: index('ss_iso_date_idx').on(t.isoDate),
    receivedAtIdx: index('ss_received_at_idx').on(t.receivedAtMs),
  }),
);
