import { Type, type Static } from '@sinclair/typebox';

export const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
export const MetricKey = Type.String({ minLength: 1, maxLength: 64 });
export const UnixMs = Type.Integer({ minimum: 0 });
export const UnixSeconds = Type.Integer({ minimum: 0 });

/** Longest string record id the server accepts. */
export const RECORD_ID_MAX_LENGTH = 128;

/**
 * Record identity within a collection, sent as-is: a non-negative integer (a
 * client's integer PK) or a string of 1–128 characters (a UUID or a natural
 * key). Uniqueness is only required per collection (the server keys on
 * `(collection, id)`). The server keeps the type: an integer id comes back as
 * an integer, a string id as a string, and `5` and `"5"` are different ids.
 */
export const RecordId = Type.Union([
  Type.Integer({ minimum: 0 }),
  Type.String({ minLength: 1, maxLength: RECORD_ID_MAX_LENGTH }),
]);
export type RecordId = Static<typeof RecordId>;

export const DeletionsBatchWrite = Type.Object({
  ids: Type.Array(RecordId, { maxItems: 500 }),
});

export const DeletionsBatchAck = Type.Object({
  deleted: Type.Array(RecordId),
  serverNowMs: Type.Integer(),
});
