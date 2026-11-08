import type { RecordId, RecordWrite } from '@zykeco/sync-protocol';

/**
 * The single, collection-agnostic store backing all synced data. Every
 * collection (daily metrics, activities, sleep sessions, …) shares one table
 * keyed by `(collection, id)`; the domain shape lives inside each record's
 * JSON `payload` / `attachment` and is owned by the client. Ids keep their
 * type: integer ids come back as numbers, string ids as strings.
 */
export interface RecordsStore {
  /**
   * Upserts rows in `collection` by id (LWW on `updatedAt`). Every accepted
   * row is stamped with `serverNowMs` (its server-received time) so a future
   * pull path can cursor on server time rather than client clocks. Returns
   * the ids that were stored.
   */
  upsertBatch(
    collection: string,
    rows: readonly RecordWrite[],
    serverNowMs: number,
  ): Promise<RecordId[]>;
  /** Hard-deletes rows by id within `collection`. Returns the ids actually removed. */
  deleteBatch(collection: string, ids: readonly RecordId[]): Promise<RecordId[]>;
  /** Hard-deletes every record across all collections. Returns the count deleted. */
  wipeAll(): Promise<number>;
}
