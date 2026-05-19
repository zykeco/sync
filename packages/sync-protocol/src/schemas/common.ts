import { Type } from '@sinclair/typebox';

export const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
export const MetricKey = Type.String({ minLength: 1, maxLength: 64 });
export const UnixMs = Type.Integer({ minimum: 0 });
export const UnixSeconds = Type.Integer({ minimum: 0 });
export const EntityId = Type.Integer({ minimum: 0 });

export const BatchAck = Type.Object({
  stored: Type.Array(EntityId),
  serverNowMs: Type.Integer(),
});

export const DeletionsBatchWrite = Type.Object({
  ids: Type.Array(EntityId, { maxItems: 200 }),
});

export const DeletionsBatchAck = Type.Object({
  deleted: Type.Array(EntityId),
  serverNowMs: Type.Integer(),
});
