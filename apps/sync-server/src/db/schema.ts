import {
  blob,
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
    receivedAt: integer('received_at').notNull(),
  },
  (t) => ({
    receivedAtIdx: index('dm_received_at_idx').on(t.receivedAt),
    metricDateIdx: index('dm_metric_date_idx').on(t.metricKey, t.isoDate),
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
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    receivedAt: integer('received_at').notNull(),
  },
  (t) => ({
    receivedAtIdx: index('wm_received_at_idx').on(t.receivedAt),
    metricWeekIdx: index('wm_metric_week_idx').on(t.metricKey, t.weekStartIsoDate),
    naturalKey: uniqueIndex('wm_natural_key_idx').on(t.weekStartIsoDate, t.metricKey),
  }),
);

export const sleepSessions = sqliteTable(
  'sleep_sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: false }),
    isoDate: text('iso_date').notNull(),
    updatedAt: integer('updated_at').notNull(),
    receivedAt: integer('received_at').notNull(),
    payloadVersion: integer('payload_version').notNull().default(1),
    payload: text('payload', { mode: 'json' }).notNull(),
  },
  (t) => ({
    isoDateIdx: index('ss_iso_date_idx').on(t.isoDate),
    receivedAtIdx: index('ss_received_at_idx').on(t.receivedAt),
  }),
);
