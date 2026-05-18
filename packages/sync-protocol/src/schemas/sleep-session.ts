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

// Server-validated envelope. Only metadata used for sync/lookups is typed here;
// the domain shape lives inside `payload` and is owned by the mobile app.
export const SleepSessionEnvelope = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    isoDate: IsoDate,
    updatedAtMs: UnixMs,
    deletedAtMs: Type.Optional(Type.Union([UnixMs, Type.Null()])),
    payloadVersion: Type.Integer({ minimum: 1 }),
    payload: Type.Object({}, { additionalProperties: true }),
  },
  { additionalProperties: false },
);
export type SleepSessionEnvelope = Static<typeof SleepSessionEnvelope>;

export const SleepSessionWrite = SleepSessionEnvelope;
export type SleepSessionWrite = Static<typeof SleepSessionWrite>;

export const SleepSessionRow = Type.Intersect([
  SleepSessionEnvelope,
  Type.Object({ receivedAtMs: UnixMs }),
]);
export type SleepSessionRow = Static<typeof SleepSessionRow>;

// Client-side helper describing the current (v1) payload shape. Documentation /
// type-narrowing only — the wire deliberately accepts arbitrary payload keys.
export const SleepSessionPayloadV1 = Type.Object(
  {
    type: SleepSessionType,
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
  },
  { additionalProperties: true },
);
export type SleepSessionPayloadV1 = Static<typeof SleepSessionPayloadV1>;

export function makeSleepSessionWrite(args: {
  id: string;
  isoDate: string;
  updatedAtMs: number;
  payload: SleepSessionPayloadV1;
  deletedAtMs?: number | null;
  payloadVersion?: number;
}): SleepSessionWrite {
  const write: SleepSessionWrite = {
    id: args.id,
    isoDate: args.isoDate,
    updatedAtMs: args.updatedAtMs,
    payloadVersion: args.payloadVersion ?? 1,
    payload: args.payload,
  };
  if (args.deletedAtMs !== undefined) write.deletedAtMs = args.deletedAtMs;
  return write;
}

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
