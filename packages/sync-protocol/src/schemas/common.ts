import { Type, type Static } from '@sinclair/typebox';

export const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
export const MetricKey = Type.String({ minLength: 1, maxLength: 64 });
export const UnixMs = Type.Integer({ minimum: 0 });
export const UnixSeconds = Type.Integer({ minimum: 0 });

/**
 * Record identity within a collection — the client's existing integer PK, sent
 * as-is. Uniqueness is only required per collection (the server keys on
 * `(collection, id)`).
 */
export const RecordId = Type.Integer({ minimum: 0 });
export type RecordId = Static<typeof RecordId>;

export const DeletionsBatchWrite = Type.Object({
  ids: Type.Array(RecordId, { maxItems: 500 }),
});

export const DeletionsBatchAck = Type.Object({
  deleted: Type.Array(RecordId),
  serverNowMs: Type.Integer(),
});
