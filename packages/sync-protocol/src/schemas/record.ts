import { Type, type Static } from '@sinclair/typebox';

import { RecordId, UnixMs } from './common.js';

/**
 * The generic, schemaless sync envelope. Every synced collection (daily
 * metrics, activities, sleep sessions, …) travels as a `RecordEnvelope`. Only
 * the fields the server needs for sync mechanics are typed here:
 *
 *   - `id`            stable identity within a collection (string; the server
 *                     is agnostic to whether the client uses ints or uuids).
 *   - `updatedAt`     drives last-write-wins conflict resolution.
 *   - `payloadVersion` lets the client evolve the payload shape over time.
 *   - `payload`       the domain object — owned entirely by the mobile app.
 *   - `attachment`    an optional, heavier secondary blob (e.g. an activity's
 *                     heart-rate samples). Stored alongside the record but kept
 *                     out of list-style reads. `null`/omitted for most records.
 *
 * The domain shape inside `payload` / `attachment` is deliberately untyped on
 * the wire so a mobile schema change never requires a server change.
 */
const JsonObject = Type.Object({}, { additionalProperties: true });

export const RecordEnvelope = Type.Object(
  {
    id: RecordId,
    updatedAt: UnixMs,
    payloadVersion: Type.Integer({ minimum: 1 }),
    payload: JsonObject,
    attachment: Type.Optional(Type.Union([JsonObject, Type.Null()])),
  },
  { additionalProperties: false },
);
export type RecordWrite = Static<typeof RecordEnvelope>;

export const RecordsBatchWrite = Type.Object({
  rows: Type.Array(RecordEnvelope, { maxItems: 500 }),
});
export type RecordsBatchWrite = Static<typeof RecordsBatchWrite>;

export const RecordsBatchAck = Type.Object({
  stored: Type.Array(RecordId),
  serverNowMs: Type.Integer(),
});
export type RecordsBatchAck = Static<typeof RecordsBatchAck>;
