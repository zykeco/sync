import { Type, type Static } from '@sinclair/typebox';

export const BlobMetadata = Type.Object({
  id: Type.String({ minLength: 1 }),
  size: Type.Integer({ minimum: 0 }),
  contentType: Type.String(),
  createdAt: Type.Integer(),
  updatedAt: Type.Integer(),
});
export type BlobMetadata = Static<typeof BlobMetadata>;

export const BlobPutResponse = Type.Object({
  metadata: BlobMetadata,
});
export type BlobPutResponse = Static<typeof BlobPutResponse>;
