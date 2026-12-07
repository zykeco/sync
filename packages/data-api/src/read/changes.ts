import { isCollection, type Collection } from '@zykeco/sync-protocol';

import { cursorExpired, decodeFeedCursor, encodeFeedCursor } from '../cursor.js';
import { badRequest } from '../errors.js';
import { idOf, jx, marks, numberOf, rowsOf, type SqlClient, type SqlValue } from '../sql.js';
import { loadReadContext, META_STATEMENT, storeMetaOf } from './context.js';
import { DEFAULT_LIMIT, MAX_LIMIT } from './list.js';
import { hiddenScoreFilter, hiddenScoreIdFilter } from './preferences.js';
import { rawRecord, recordOf } from './records.js';

export interface ChangesParams {
  cursor?: string | undefined;
  collections?: string[] | undefined;
  include?: string[] | undefined;
  limit?: number | undefined;
}

export interface Change {
  collection: string;
  id: number | string;
  op: 'upsert' | 'delete';
  changeSeq: number;
  /** The record's `updatedAt` for an upsert, the deletion time for a delete. */
  updatedAt: number;
  record?: Record<string, unknown>;
}

export interface ChangesPage {
  data: Change[];
  nextCursor: string;
  hasMore: boolean;
}

/** `collections=a,b` and `collections=a&collections=b` alike. */
function collectionsOf(values: string[] | undefined): Collection[] | null {
  if (!values || values.length === 0) return null;
  const names = [...new Set(values.flatMap((v) => v.split(',')).map((v) => v.trim()))].filter(
    (v) => v !== '',
  );
  for (const name of names) {
    if (!isCollection(name)) throw badRequest(`unknown collection: ${name}`, { collection: name });
  }
  return names as Collection[];
}

/**
 * The change feed: every record that changed after the cursor, in
 * `change_seq` order, as an upsert or a delete. It promises the latest state,
 * not every step: each record keeps only its latest sequence, so changes
 * between two reads are coalesced. Treat an entry as "this key changed, fetch
 * its current state".
 *
 * Without a cursor the feed starts at the beginning (every current record and
 * every kept deletion). A cursor of an earlier epoch (a wipe since), or one
 * below the prune watermark (deletions it would have needed are gone), answers
 * `410 cursor_expired`: read everything again. When the page is not full the
 * next cursor is the store's head, so entries this caller may not see (hidden
 * scores) never hold a reader back.
 */
export async function readChanges(client: SqlClient, params: ChangesParams): Promise<ChangesPage> {
  const limit = params.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw badRequest(`limit must be an integer from 1 to ${MAX_LIMIT}`, { parameter: 'limit' });
  }
  const collections = collectionsOf(params.collections);
  const withRecords = params.include?.includes('records') ?? false;
  const cursor = params.cursor === undefined ? null : decodeFeedCursor(params.cursor);
  const after = cursor?.seq ?? 0;

  const ctx = await loadReadContext(client);
  const hiddenRecords = hiddenScoreFilter(ctx.prefs, jx('metricKey'));
  const hiddenIds = hiddenScoreIdFilter(ctx.prefs);
  const inCollections = collections ? ` AND collection IN (${marks(collections.length)})` : '';
  const collectionArgs: SqlValue[] = collections ?? [];
  const recordFilter =
    hiddenRecords === null
      ? ''
      : ` AND (collection NOT IN ('daily_metrics', 'weekly_metrics') OR ${hiddenRecords})`;

  const recordColumns = withRecords
    ? "collection, id, change_seq, updated_at, 'upsert' AS op, payload_version, payload"
    : "collection, id, change_seq, updated_at, 'upsert' AS op, NULL AS payload_version, NULL AS payload";
  const sql =
    'SELECT * FROM (' +
    `SELECT ${recordColumns} FROM records WHERE change_seq > ?${inCollections}${recordFilter} ` +
    'UNION ALL ' +
    "SELECT collection, id, change_seq, deleted_at AS updated_at, 'delete' AS op, NULL, NULL " +
    `FROM record_tombstones WHERE change_seq > ?${inCollections}` +
    (hiddenIds ? ` AND ${hiddenIds}` : '') +
    ') ORDER BY change_seq LIMIT ?';

  const [meta, result] = await client.batch(
    [
      META_STATEMENT,
      {
        sql,
        args: [after, ...collectionArgs, after, ...collectionArgs, limit + 1],
      },
    ],
    'read',
  );
  const state = storeMetaOf(rowsOf(meta));
  if (cursor && (cursor.epoch !== state.epoch || cursor.seq < state.prunedThrough)) {
    throw cursorExpired();
  }

  const rows = rowsOf(result);
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const data = page.map((row): Change => {
    const op = row.op === 'delete' ? 'delete' : 'upsert';
    const change: Change = {
      collection: String(row.collection),
      id: idOf(row.id),
      op,
      changeSeq: numberOf(row.change_seq),
      updatedAt: numberOf(row.updated_at),
    };
    if (withRecords && op === 'upsert') change.record = rawRecord(recordOf(row));
    return change;
  });
  const last = data.at(-1);
  const nextSeq = hasMore && last ? last.changeSeq : Math.max(after, state.head);
  return { data, nextCursor: encodeFeedCursor(state.epoch, nextSeq), hasMore };
}
