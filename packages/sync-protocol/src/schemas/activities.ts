import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, UnixMs } from './common.js';

export const ActivityWrite = Type.Object({
  id: EntityId,
  type: Type.Union([Type.String(), Type.Null()]),
  source: Type.String(),
  startedAtUtc: UnixMs,
  endedAtUtc: UnixMs,
  title: Type.Union([Type.String(), Type.Null()]),
  notes: Type.Union([Type.String(), Type.Null()]),
  sRpe: Type.Union([Type.Integer(), Type.Null()]),
  feelingBefore: Type.Union([Type.Integer(), Type.Null()]),
  feelingAfter: Type.Union([Type.Integer(), Type.Null()]),
  deviceId: Type.Union([Type.String(), Type.Null()]),
  indoorOutdoor: Type.Union([Type.String(), Type.Null()]),
  avgBpm: Type.Union([Type.Number(), Type.Null()]),
  maxBpm: Type.Union([Type.Number(), Type.Null()]),
  minBpm: Type.Union([Type.Number(), Type.Null()]),
  hrSampleCount: Type.Union([Type.Integer(), Type.Null()]),
  trimp: Type.Union([Type.Number(), Type.Null()]),
  cardioLoad: Type.Union([Type.Number(), Type.Null()]),
  movementLoad: Type.Union([Type.Number(), Type.Null()]),
  loadScore: Type.Union([Type.Number(), Type.Null()]),
  hrSpikes: Type.Union([Type.Integer(), Type.Null()]),
  calories: Type.Union([Type.Number(), Type.Null()]),
  hrZoneDistribution: Type.Union([Type.String(), Type.Null()]),
  accelEnergyTotal: Type.Union([Type.Number(), Type.Null()]),
  recoveryHrBpm: Type.Union([Type.Number(), Type.Null()]),
  distanceMeters: Type.Union([Type.Number(), Type.Null()]),
  avgPaceSecPerKm: Type.Union([Type.Number(), Type.Null()]),
  elevationGainMeters: Type.Union([Type.Number(), Type.Null()]),
  weatherTempCelsius: Type.Union([Type.Number(), Type.Null()]),
  weatherHumidityPct: Type.Union([Type.Number(), Type.Null()]),
  weatherCondition: Type.Union([Type.String(), Type.Null()]),
  weatherWindSpeedMs: Type.Union([Type.Number(), Type.Null()]),
  isDeleted: Type.Integer(),
  createdAt: UnixMs,
  updatedAt: UnixMs,
});
export type ActivityWrite = Static<typeof ActivityWrite>;

export const ActivitiesBatchWrite = Type.Object({
  rows: Type.Array(ActivityWrite, { maxItems: 200 }),
});
export type ActivitiesBatchWrite = Static<typeof ActivitiesBatchWrite>;

export const ActivitiesBatchAck = BatchAck;
export type ActivitiesBatchAck = Static<typeof ActivitiesBatchAck>;
