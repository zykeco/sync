import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, IsoDate, MetricKey, UnixMs } from './common.js';

export const DailyMetricRow = Type.Object({
  isoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  createdAtMs: UnixMs,
  updatedAtMs: UnixMs,
  receivedAtMs: UnixMs,
});
export type DailyMetricRow = Static<typeof DailyMetricRow>;

export const DailyMetricWrite = Type.Object({
  isoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  createdAtMs: UnixMs,
  updatedAtMs: UnixMs,
});
export type DailyMetricWrite = Static<typeof DailyMetricWrite>;

export const DailyMetricsBatchWrite = Type.Object({
  rows: Type.Array(DailyMetricWrite, { maxItems: 500 }),
});
export type DailyMetricsBatchWrite = Static<typeof DailyMetricsBatchWrite>;

export const DailyMetricsBatchAck = BatchAck;
export type DailyMetricsBatchAck = Static<typeof DailyMetricsBatchAck>;

export const DailyMetricsListResponse = Type.Object({
  rows: Type.Array(DailyMetricRow),
  serverNowMs: Type.Integer(),
});
export type DailyMetricsListResponse = Static<typeof DailyMetricsListResponse>;
