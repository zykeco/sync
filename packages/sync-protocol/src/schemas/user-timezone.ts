import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, UnixMs } from './common.js';

export const USER_TIMEZONE_TYPES = ['initial', 'travel', 'dst_change'] as const;

export const UserTimezoneWrite = Type.Object({
  id: EntityId,
  timezone: Type.String({ minLength: 1, maxLength: 128 }),
  type: Type.Union(USER_TIMEZONE_TYPES.map((v) => Type.Literal(v))),
  utcOffsetMinutes: Type.Integer(),
  effectiveFrom: UnixMs,
});
export type UserTimezoneWrite = Static<typeof UserTimezoneWrite>;

export const UserTimezonesBatchWrite = Type.Object({
  rows: Type.Array(UserTimezoneWrite, { maxItems: 500 }),
});
export type UserTimezonesBatchWrite = Static<typeof UserTimezonesBatchWrite>;

export const UserTimezonesBatchAck = BatchAck;
export type UserTimezonesBatchAck = Static<typeof UserTimezonesBatchAck>;
