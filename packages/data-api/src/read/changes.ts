import { isCollection, type Collection } from '@zykeco/sync-protocol';

import {
  assertCursorState,
  cursorExpired,
  decodeFeedCursor,
  encodeFeedCursor,
  type CursorState,
} from '../cursor.js';
import { badRequest } from '../errors.js';
import {
  idOf,
  jx,
  marks,
  numberOf,
  type SqlClient,
  type SqlStatement,
  type SqlValue,
} from '../sql.js';
import { readSnapshot } from './context.js';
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
 * The feed query. Each arm walks its own `change_seq` index and stops after a
 * page, so a page reads only its rows, never everything after the cursor: a
 * full read after a 410 would otherwise be quadratic in the store size.
 */
export function changesQuery(options: {
  after: number;
  collections: readonly Collection[] | null;
  withRecords: boolean;
  limit: number;
}): SqlStatement {
  const { after, collections, withRecords, limit } = options;
  // Unary `+` keeps the collection term out of index selection: with it, SQLite
  // may pick a `(collection, …)` index and sort everything after the cursor.
  const inCollections = collections ? ` AND +collection IN (${marks(collections.length)})` : '';
  const collectionArgs: SqlValue[] = collections ? [...collections] : [];
  const recordFilter = ` AND (collection NOT IN ('daily_metrics', 'weekly_metrics') OR ${hiddenScoreFilter(jx('metricKey'))})`;
  const recordColumns = withRecords
    ? "collection, id, change_seq, updated_at, 'upsert' AS op, payload_version, payload"
    : "collection, id, change_seq, updated_at, 'upsert' AS op, NULL AS payload_version, NULL AS payload";
  // Each arm walks its own index in order and stops after a page, so the outer
  // sort sees at most 2 × limit rows whatever the planner does with the union.
  const tombstoneFilter = ` AND ${hiddenScoreIdFilter()}`;
  return {
    sql:
      'SELECT * FROM (' +
      `SELECT * FROM (SELECT ${recordColumns} FROM records ` +
      `WHERE change_seq > ?${inCollections}${recordFilter} ORDER BY change_seq LIMIT ?) ` +
      'UNION ALL ' +
      "SELECT * FROM (SELECT collection, id, change_seq, deleted_at AS updated_at, 'delete' AS op, " +
      'NULL AS payload_version, NULL AS payload FROM record_tombstones ' +
      `WHERE change_seq > ?${inCollections}${tombstoneFilter} ORDER BY change_seq LIMIT ?)` +
      ') ORDER BY change_seq LIMIT ?',
    args: [after, ...collectionArgs, limit, after, ...collectionArgs, limit, limit],
  };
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
 * `410 cursor_expired`: read everything again. So does a cursor issued while
 * the Ready Score was shown when it is hidden now, or the other way round: the
 * feed cannot replay what it skipped nor withdraw what it delivered. When the page is not full the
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

  const query = changesQuery({ after, collections, withRecords, limit: limit + 1 });
  const { ctx, meta, results } = await readSnapshot(client, [query]);
  const state: CursorState = { epoch: meta.epoch, scoreHidden: ctx.scoreHidden };
  if (cursor) {
    assertCursorState(cursor, state);
    if (cursor.seq < meta.prunedThrough) throw cursorExpired();
  }

  const rows = results[0] ?? [];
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
  const nextSeq = hasMore && last ? last.changeSeq : Math.max(after, meta.head);
  return { data, nextCursor: encodeFeedCursor(state, nextSeq), hasMore };
}
