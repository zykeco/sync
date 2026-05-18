import type { BlobMetadata } from '@zyke/sync-protocol';

export interface BlobStore {
  put(id: string, bytes: Uint8Array, contentType: string): Promise<BlobMetadata>;
  get(id: string): Promise<{ bytes: Uint8Array; metadata: BlobMetadata } | null>;
  delete(id: string): Promise<boolean>;
  head(id: string): Promise<BlobMetadata | null>;
}
