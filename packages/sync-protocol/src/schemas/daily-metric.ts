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

export const DailyMetricsBatchWrite = Type.Object({
  rows: Type.Array(DailyMetricWrite, { maxItems: 500 }),
});
export type DailyMetricsBatchWrite = Static<typeof DailyMetricsBatchWrite>;

export const DailyMetricsBatchAck = BatchAck;
export type DailyMetricsBatchAck = Static<typeof DailyMetricsBatchAck>;
