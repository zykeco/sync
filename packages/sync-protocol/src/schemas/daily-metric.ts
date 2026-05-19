import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, IsoDate, MetricKey, UnixMs } from './common.js';

export const DailyMetricWrite = Type.Object({
  id: EntityId,
  isoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  createdAt: UnixMs,
  updatedAt: UnixMs,
});
export type DailyMetricWrite = Static<typeof DailyMetricWrite>;

export const DailyMetricRow = Type.Object({
  id: EntityId,
  isoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  createdAt: UnixMs,
  updatedAt: UnixMs,
  receivedAt: UnixMs,
});
export type DailyMetricRow = Static<typeof DailyMetricRow>;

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
