import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, UnixMs } from './common.js';

export const HeartRateMinuteWrite = Type.Object({
  id: EntityId,
  minuteStartUtc: UnixMs,
  bpmMean: Type.Number(),
  bpmMin: Type.Integer(),
  bpmMax: Type.Integer(),
  sampleCount: Type.Integer(),
  deviceId: Type.Integer(),
  updatedAt: UnixMs,
});
export type HeartRateMinuteWrite = Static<typeof HeartRateMinuteWrite>;

export const HeartRateMinutesBatchWrite = Type.Object({
  rows: Type.Array(HeartRateMinuteWrite, { maxItems: 500 }),
});
export type HeartRateMinutesBatchWrite = Static<typeof HeartRateMinutesBatchWrite>;

export const HeartRateMinutesBatchAck = BatchAck;
export type HeartRateMinutesBatchAck = Static<typeof HeartRateMinutesBatchAck>;
