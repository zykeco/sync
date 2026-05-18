import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, IsoDate, MetricKey, UnixMs } from './common.js';

export const WeeklyMetricRow = Type.Object({
  weekStartIsoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  createdAtMs: UnixMs,
  updatedAtMs: UnixMs,
  receivedAtMs: UnixMs,
});
export type WeeklyMetricRow = Static<typeof WeeklyMetricRow>;

export const WeeklyMetricWrite = Type.Object({
  weekStartIsoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  createdAtMs: UnixMs,
  updatedAtMs: UnixMs,
});
export type WeeklyMetricWrite = Static<typeof WeeklyMetricWrite>;

export const WeeklyMetricsBatchWrite = Type.Object({
  rows: Type.Array(WeeklyMetricWrite, { maxItems: 500 }),
});
export type WeeklyMetricsBatchWrite = Static<typeof WeeklyMetricsBatchWrite>;

export const WeeklyMetricsBatchAck = BatchAck;
export type WeeklyMetricsBatchAck = Static<typeof WeeklyMetricsBatchAck>;

export const WeeklyMetricsListResponse = Type.Object({
  rows: Type.Array(WeeklyMetricRow),
  serverNowMs: Type.Integer(),
});
export type WeeklyMetricsListResponse = Static<typeof WeeklyMetricsListResponse>;
