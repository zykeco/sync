import { Type, type Static } from '@sinclair/typebox';

import { BatchAck, EntityId, IsoDate, UnixMs } from './common.js';

export const HrZoneHistoryWrite = Type.Object({
  id: EntityId,
  effectiveFromIsoDate: IsoDate,
  zone1: Type.Integer(),
  zone2: Type.Integer(),
  zone3: Type.Integer(),
  zone4: Type.Integer(),
  zone5: Type.Integer(),
  createdAt: UnixMs,
});
export type HrZoneHistoryWrite = Static<typeof HrZoneHistoryWrite>;

export const HrZoneHistoriesBatchWrite = Type.Object({
  rows: Type.Array(HrZoneHistoryWrite, { maxItems: 500 }),
});
export type HrZoneHistoriesBatchWrite = Static<typeof HrZoneHistoriesBatchWrite>;

export const HrZoneHistoriesBatchAck = BatchAck;
export type HrZoneHistoriesBatchAck = Static<typeof HrZoneHistoriesBatchAck>;
