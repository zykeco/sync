import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId } from './common.js';

export const ActivityHeartRateWrite = Type.Object({
  id: EntityId,
  activityId: EntityId,
  offsetMs: Type.Integer(),
  bpm: Type.Number(),
});
export type ActivityHeartRateWrite = Static<typeof ActivityHeartRateWrite>;

export const ActivityHeartRatesBatchWrite = Type.Object({
  rows: Type.Array(ActivityHeartRateWrite, { maxItems: 500 }),
});
export type ActivityHeartRatesBatchWrite = Static<typeof ActivityHeartRatesBatchWrite>;

export const ActivityHeartRatesBatchAck = BatchAck;
export type ActivityHeartRatesBatchAck = Static<typeof ActivityHeartRatesBatchAck>;
