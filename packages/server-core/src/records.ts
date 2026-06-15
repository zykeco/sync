import type { RecordWrite } from '@zykeco/sync-protocol';

/**
 * The single, collection-agnostic store backing all synced data. Every
 * collection (daily metrics, activities, sleep sessions, …) shares one table
 * keyed by `(collection, id)`; the domain shape lives inside each record's
 * JSON `payload` / `attachment` and is owned by the client.
 */
export interface RecordsStore {
  /**
   * Upserts rows in `collection` by id (LWW on `updatedAt`). Returns the ids
   * that were stored.
   */
  upsertBatch(
    collection: string,
    rows: readonly RecordWrite[],
    serverNowMs: number,
  ): Promise<number[]>;
  /** Hard-deletes rows by id within `collection`. Returns ids processed. */
  deleteBatch(collection: string, ids: readonly number[]): Promise<number[]>;
  /** Hard-deletes every row in a single collection. Returns the count deleted. */
  wipeCollection(collection: string): Promise<number>;
  /** Hard-deletes every record across all collections. Returns the count deleted. */
  wipeAll(): Promise<number>;
}
