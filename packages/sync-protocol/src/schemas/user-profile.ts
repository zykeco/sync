import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, IsoDate, UnixMs } from './common.js';

export const BIOLOGICAL_GENDERS = ['male', 'female'] as const;
export const TRAINING_BACKGROUNDS = [
  'occasional',
  'regular',
  'frequent',
  'heavy',
  'semiPro',
  'pro',
] as const;
export const TYPICAL_DAYS = ['mostlySitting', 'mostlyStanding', 'mostlyMoving'] as const;
export const DATA_RETENTION_LEVELS = ['short', 'medium', 'long', 'ultralong', 'forever'] as const;

const nullableInt = Type.Union([Type.Integer(), Type.Null()]);
const nullableReal = Type.Union([Type.Number(), Type.Null()]);

export const UserProfileWrite = Type.Object({
  id: EntityId,
  name: Type.String({ minLength: 1, maxLength: 256 }),
  birthDate: IsoDate,
  height: Type.Number(),
  weight: Type.Number(),
  biologicalGender: Type.Union(BIOLOGICAL_GENDERS.map((v) => Type.Literal(v))),
  maxHeartRate: nullableInt,
  maxHeartRateManually: nullableInt,
  restingHeartRate: nullableInt,
  vo2Max: nullableReal,
  heartRateZonesManually: nullableInt,
  hrZone1: nullableInt,
  hrZone2: nullableInt,
  hrZone3: nullableInt,
  hrZone4: nullableInt,
  hrZone5: nullableInt,
  trainingBackground: Type.Union([
    ...TRAINING_BACKGROUNDS.map((v) => Type.Literal(v)),
    Type.Null(),
  ]),
  typicalDay: Type.Union([...TYPICAL_DAYS.map((v) => Type.Literal(v)), Type.Null()]),
  sleepGoalMinutes: nullableInt,
  dataRetentionLevel: Type.Union([
    ...DATA_RETENTION_LEVELS.map((v) => Type.Literal(v)),
    Type.Null(),
  ]),
  createdAt: UnixMs,
  updatedAt: UnixMs,
});
export type UserProfileWrite = Static<typeof UserProfileWrite>;

export const UserProfilesBatchWrite = Type.Object({
  rows: Type.Array(UserProfileWrite, { maxItems: 10 }),
});
export type UserProfilesBatchWrite = Static<typeof UserProfilesBatchWrite>;

export const UserProfilesBatchAck = BatchAck;
export type UserProfilesBatchAck = Static<typeof UserProfilesBatchAck>;
