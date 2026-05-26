import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, IsoDate, MetricKey, UnixMs } from './common.js';

export const WeeklyMetricWrite = Type.Object({
  id: EntityId,
  weekStartIsoDate: IsoDate,
  metricKey: MetricKey,
  value: Type.Number(),
  metadata: Type.Optional(Type.Unknown()),
  createdAt: UnixMs,
  updatedAt: UnixMs,
});
export type WeeklyMetricWrite = Static<typeof WeeklyMetricWrite>;

export const WeeklyMetricsBatchWrite = Type.Object({
  rows: Type.Array(WeeklyMetricWrite, { maxItems: 500 }),
});
export type WeeklyMetricsBatchWrite = Static<typeof WeeklyMetricsBatchWrite>;

export const WeeklyMetricsBatchAck = BatchAck;
export type WeeklyMetricsBatchAck = Static<typeof WeeklyMetricsBatchAck>;
