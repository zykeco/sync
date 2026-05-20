import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, IsoDate, UnixMs } from './common.js';

export const DailyStressBurdenWrite = Type.Object({
  id: EntityId,
  isoDate: IsoDate,
  timezone: Type.String({ minLength: 1, maxLength: 128 }),
  intervalsRelaxed: Type.Integer(),
  intervalsBalanced: Type.Integer(),
  intervalsElevated: Type.Integer(),
  intervalsHigh: Type.Integer(),
  intervalsScored: Type.Integer(),
  meanScore: Type.Number(),
  peakScore: Type.Number(),
  peakScoreUtc: UnixMs,
  stressBurden: Type.Number(),
  updatedAt: UnixMs,
});
export type DailyStressBurdenWrite = Static<typeof DailyStressBurdenWrite>;

export const DailyStressBurdensBatchWrite = Type.Object({
  rows: Type.Array(DailyStressBurdenWrite, { maxItems: 500 }),
});
export type DailyStressBurdensBatchWrite = Static<typeof DailyStressBurdensBatchWrite>;

export const DailyStressBurdensBatchAck = BatchAck;
export type DailyStressBurdensBatchAck = Static<typeof DailyStressBurdensBatchAck>;
