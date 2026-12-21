import {
  COLLECTIONS,
  FULL_ACCESS,
  isCollection,
  type Collection,
  type GroupAccess,
  type SharingGroup,
} from '@zykeco/sync-protocol';
import { metricKeySql } from '@zykeco/server-core';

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
  type Frag,
  type SqlClient,
  type SqlStatement,
  type SqlValue,
} from '../sql.js';
import { readSnapshot } from './context.js';
import { DEFAULT_LIMIT, MAX_LIMIT } from './list.js';
import { hiddenScoreFilter, hiddenScoreIdFilter } from './preferences.js';
import { rawRecord, recordOf } from './records.js';
import { accessFingerprint, projectRecord, rowCondition, withheldMeta } from './sharing.js';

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
  /** The groups the requested collections can carry that this reader may not see; absent when none. */
  meta?: { withheld: SharingGroup[] };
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
  /**
   * The reader's effective sharing access (default: everything): records and
   * deletions of withheld groups are left out, by payload and by id.
   */
  access?: GroupAccess | undefined;
}): SqlStatement {
  const { after, collections, withRecords, limit } = options;
  const access = options.access ?? FULL_ACCESS;
  // Unary `+` keeps the collection term out of index selection: with it, SQLite
  // may pick a `(collection, …)` index and sort everything after the cursor.
  const inCollections = collections ? ` AND +collection IN (${marks(collections.length)})` : '';
  const collectionArgs: SqlValue[] = collections ? [...collections] : [];
  const recordFilter = ` AND (collection NOT IN ('daily_metrics', 'weekly_metrics') OR ${hiddenScoreFilter(jx('metricKey'))})`;
  // `metric_key`: the effective metric key of a metric record (`''` when it
  // names none) and the key a tombstone kept (see `tombstoneSharing`), for the
  // webhook dispatcher, which classifies each row itself, a thin upsert
  // included (no payload, and an old app's integer id names no key). Internal:
  // never part of a change or an event.
  const recordKey =
    "CASE WHEN collection IN ('daily_metrics', 'weekly_metrics') " +
    `THEN coalesce(${metricKeySql({ id: 'records.id', payload: 'records.payload' })}, '') END AS metric_key`;
  const recordColumns = withRecords
    ? `collection, id, change_seq, updated_at, 'upsert' AS op, payload_version, payload, ${recordKey}`
    : `collection, id, change_seq, updated_at, 'upsert' AS op, NULL AS payload_version, NULL AS payload, ${recordKey}`;
  // Each arm walks its own index in order and stops after a page, so the outer
  // sort sees at most 2 × limit rows whatever the planner does with the union.
  const tombstoneFilter = ` AND ${hiddenScoreIdFilter()}`;
  const sharedRecord = rowCondition(access, { collection: '+collection' });
  const sharedTombstone = tombstoneSharing(access);
  return {
    sql:
      'SELECT * FROM (' +
      `SELECT * FROM (SELECT ${recordColumns} FROM records ` +
      `WHERE change_seq > ?${inCollections}${recordFilter}` +
      `${sharedRecord ? ` AND ${sharedRecord.sql}` : ''} ORDER BY change_seq LIMIT ?) ` +
      'UNION ALL ' +
      "SELECT * FROM (SELECT collection, id, change_seq, deleted_at AS updated_at, 'delete' AS op, " +
      'NULL AS payload_version, NULL AS payload, metric_key FROM record_tombstones ' +
      `WHERE change_seq > ?${inCollections}${tombstoneFilter}` +
      `${sharedTombstone ? ` AND ${sharedTombstone.sql}` : ''} ORDER BY change_seq LIMIT ?)` +
      ') ORDER BY change_seq LIMIT ?',
    args: [
      after,
      ...collectionArgs,
      ...(sharedRecord?.args ?? []),
      limit,
      after,
      ...collectionArgs,
      ...(sharedTombstone?.args ?? []),
      limit,
      limit,
    ],
  };
}

/**
 * The sharing rule over deletions, which carry no payload: the metric key the
 * delete trigger kept on the tombstone decides (change feed version 2), like
 * the payload decides for a record, so a deletion reaches exactly the readers
 * its record reached, whatever its id looks like.
 *
 * A tombstone written before version 2 has no stored key: its id decides
 * (`stress_level:2026-12-01` names its key, like `hiddenScoreIdFilter`), and
 * one whose id names no key (the old app's integer ids) is emitted only to
 * full access. That loses nothing: such a tombstone was written before the
 * store's upgrade, and every reader limited by sharing came later (scoped
 * credentials and sharing policies need the version that upgrades the store
 * before it serves them), so none of them held the deleted row. A reader
 * started at the upgrade or later never saw it, and one whose access changed
 * since had its cursor expired (`CursorState.access`).
 */
function tombstoneSharing(access: GroupAccess): Frag | undefined {
  return rowCondition(access, {
    collection: '+collection',
    payload: 'NULL',
    metricKey: 'metric_key',
  });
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
 * feed cannot replay what it skipped nor withdraw what it delivered. The same
 * holds for the reader's sharing access (a sharing change, a scope change).
 * When the page is not full the next cursor is the store's head, so entries
 * this caller may not see (hidden scores, withheld groups) never hold a reader
 * back. Records come with withheld embedded fields set to null.
 */
export async function readChanges(
  client: SqlClient,
  params: ChangesParams,
  access: GroupAccess = FULL_ACCESS,
): Promise<ChangesPage> {
  const limit = params.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw badRequest(`limit must be an integer from 1 to ${MAX_LIMIT}`, { parameter: 'limit' });
  }
  const collections = collectionsOf(params.collections);
  const withRecords = params.include?.includes('records') ?? false;
  const cursor = params.cursor === undefined ? null : decodeFeedCursor(params.cursor);
  const after = cursor?.seq ?? 0;

  const query = changesQuery({ after, collections, withRecords, limit: limit + 1, access });
  const { ctx, meta, results } = await readSnapshot(client, [query], { access });
  const state: CursorState = {
    epoch: meta.epoch,
    scoreHidden: ctx.scoreHidden,
    access: accessFingerprint(access),
  };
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
    if (withRecords && op === 'upsert') {
      const shared = projectRecord(recordOf(row), access);
      // The SQL already left out withheld records; a projection only nulls fields.
      if (shared) change.record = rawRecord(shared);
    }
    return change;
  });
  const last = data.at(-1);
  const nextSeq = hasMore && last ? last.changeSeq : Math.max(after, meta.head);
  return {
    data,
    nextCursor: encodeFeedCursor(state, nextSeq),
    hasMore,
    ...withheldMeta(collections ?? COLLECTIONS, access),
  };
}
