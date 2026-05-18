import { Type, type Static } from '@sinclair/typebox';

import { IsoDate, UnixMs, UnixSeconds } from './common.js';

export const SleepStage = Type.Union([
  Type.Literal('wake'),
  Type.Literal('light'),
  Type.Literal('deep'),
  Type.Literal('rem'),
]);
export type SleepStage = Static<typeof SleepStage>;

export const SleepCycle = Type.Object({
  startS: UnixSeconds,
  endS: UnixSeconds,
  stage: SleepStage,
});
export type SleepCycle = Static<typeof SleepCycle>;

export const SleepSessionType = Type.Union([Type.Literal('night'), Type.Literal('nap')]);
export type SleepSessionType = Static<typeof SleepSessionType>;

export const SleepScoreConfidence = Type.Union([
  Type.Literal('building'),
  Type.Literal('early'),
  Type.Literal('maturing'),
  Type.Literal('mature'),
]);
export type SleepScoreConfidence = Static<typeof SleepScoreConfidence>;

const sleepSessionBase = {
  type: SleepSessionType,
  isoDate: IsoDate,
  sleepOnsetS: UnixSeconds,
  wakeTimeS: UnixSeconds,
  totalInBedS: Type.Integer({ minimum: 0 }),
  totalSleepS: Type.Integer({ minimum: 0 }),
  wasoS: Type.Integer({ minimum: 0 }),
  sleepEfficiency: Type.Number({ minimum: 0, maximum: 1 }),
  restorativeSleepS: Type.Integer({ minimum: 0 }),
  cycles: Type.Array(SleepCycle),
  binaryModelVersion: Type.Union([Type.String(), Type.Null()]),
  stagesModelVersion: Type.Union([Type.String(), Type.Null()]),
  isManual: Type.Union([Type.Literal(0), Type.Literal(1)]),
  sleepDeficitS: Type.Union([Type.Integer(), Type.Null()]),
  sleepConsistencyPct: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  sleepStressBurden: Type.Union([Type.Number(), Type.Null()]),
  sleepScore: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  sleepScoreConfidence: Type.Union([SleepScoreConfidence, Type.Null()]),
  sleepScoreActiveComponents: Type.Union([Type.Array(Type.String()), Type.Null()]),
  sleepScoreValidNights: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  createdAtMs: UnixMs,
  updatedAtMs: UnixMs,
} as const;

export const SleepSessionRow = Type.Object({
  ...sleepSessionBase,
  receivedAtMs: UnixMs,
});
export type SleepSessionRow = Static<typeof SleepSessionRow>;

export const SleepSessionWrite = Type.Object(sleepSessionBase);
export type SleepSessionWrite = Static<typeof SleepSessionWrite>;

export const SleepSessionsBatchWrite = Type.Object({
  rows: Type.Array(SleepSessionWrite, { maxItems: 200 }),
});
export type SleepSessionsBatchWrite = Static<typeof SleepSessionsBatchWrite>;

export const SleepSessionsBatchAck = Type.Object({
  written: Type.Integer({ minimum: 0 }),
  serverNowMs: Type.Integer(),
});
export type SleepSessionsBatchAck = Static<typeof SleepSessionsBatchAck>;

export const SleepSessionsListResponse = Type.Object({
  rows: Type.Array(SleepSessionRow),
  serverNowMs: Type.Integer(),
});
export type SleepSessionsListResponse = Static<typeof SleepSessionsListResponse>;
