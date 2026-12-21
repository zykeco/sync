import {
  blob,
  customType,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

/**
 * A record id: an integer (an old client's row PK) or a string (a UUID or a
 * natural key). Declared `blob` so SQLite applies no type affinity: an integer
 * stays an integer and a string stays a string. An INTEGER column would turn
 * `"5"` into `5`, a TEXT column `5` into `"5"`, and old clients validate acks
 * against integer ids. Integers are bound as BigInt so they are stored as
 * INTEGER, not REAL; libsql returns them as numbers.
 */
export const recordId = customType<{ data: number | string; driverData: number | bigint | string }>(
  {
    dataType: () => 'blob',
    toDriver: (value) => (typeof value === 'number' ? BigInt(value) : value),
    fromDriver: (value) => (typeof value === 'bigint' ? Number(value) : value),
  },
);

export const blobs = sqliteTable('blobs', {
  id: text('id').primaryKey(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  bytes: blob('bytes', { mode: 'buffer' }).notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * The single, schemaless store for every synced collection. Identity is
 * `(collection, id)`; the domain shape lives entirely in the JSON `payload`,
 * so a mobile schema change never requires a server schema change.
 *
 * `attachment` holds an optional heavier secondary blob (e.g. an activity's
 * heart-rate samples). It is declared LAST on purpose: SQLite reads a row's
 * columns left-to-right only as far as the rightmost column a query touches and
 * only follows overflow-page chains for columns actually accessed — so list
 * queries that never select `attachment` skip its (potentially large) overflow
 * pages entirely.
 */
export const records = sqliteTable(
  'records',
  {
    collection: text('collection').notNull(),
    id: recordId('id').notNull(),
    updatedAt: integer('updated_at').notNull(),
    payloadVersion: integer('payload_version').notNull().default(1),
    payload: text('payload', { mode: 'json' }).notNull(),
    attachment: text('attachment', { mode: 'json' }),
    // Server-received time (ms), stamped on every accepted write. Client
    // `updatedAt` can't serve as a pull cursor — a delayed push carrying an
    // older `updatedAt` would land behind a cursor another device already
    // advanced past. `0` marks rows written before this column existed.
    // Physically after `attachment` (ALTER TABLE appends), so point-reads of
    // this column traverse attachment overflow pages — a future pull cursor
    // should filter via a `(collection, synced_at)` index, not row scans.
    syncedAt: integer('synced_at').notNull().default(0),
    // The change feed sequence (see `@zykeco/server-core` change-feed.ts),
    // stamped by triggers on every write that really changed the row. The
    // triggers and the backfill are hand-written in drizzle/0003_*.sql.
    changeSeq: integer('change_seq').notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.collection, t.id] }),
    changeSeqIdx: index('records_change_seq_idx').on(t.changeSeq),
  }),
);

/** A deleted record, kept for the change feed until pruned. Written by a trigger. */
export const recordTombstones = sqliteTable(
  'record_tombstones',
  {
    collection: text('collection').notNull(),
    id: recordId('id').notNull(),
    changeSeq: integer('change_seq').notNull(),
    deletedAt: integer('deleted_at').notNull(),
    // The metric key of the deleted row, written by the delete trigger since
    // change feed version 2 (`''`: the row named none; NULL: deleted before
    // version 2), so the feed can withhold a deletion like its record. The
    // trigger is hand-written in drizzle/0004_*.sql.
    metricKey: text('metric_key'),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.collection, t.id] }),
    changeSeqIdx: index('record_tombstones_seq_idx').on(t.changeSeq),
  }),
);

/** Change feed state: the sequence counter, the store epoch, the pruned sequence. */
export const storeMeta = sqliteTable('store_meta', {
  key: text('key').primaryKey(),
  value: integer('value').notNull(),
});

// Read-path indexes live in the migration SQL, hand-written, because drizzle-kit
// cannot codegen `json_extract(...)` expression indexes (it splits the call at
// the comma). They are composite `(collection, <json key>)` and NOT partial:
// the MCP queries bind `collection = ?`, and SQLite can't prove a bound
// parameter satisfies a partial `WHERE collection = '…'` predicate, so a partial
// index would never be used. A composite index's leading `collection` column
// handles the equality and the expression column serves the range + ORDER BY.
// Only the high-cardinality collections (heart_rate_minute, activities) are
// indexed; see drizzle/0000_*.sql. Keep these in sync if the hot read keys change.
//
// `log_entries` is deliberately not indexed, and the numbers are worth recording
// so the question does not get re-opened from first principles. Measured on ten
// years of a heavy user — 21,900 entries at six a day, alongside 200k
// heart_rate_minute rows — `list_log_entries` runs in 6.7 ms median. It is not a
// full table scan: the leading `collection` column of the existing composite
// indexes already narrows to the collection, leaving a temp B-tree for the ORDER
// BY. An expression index on (collection, isoDate, recordedAt) takes that to
// 0.04 ms, but it costs ~6 MB per user database, because a non-partial composite
// index also stores a NULL row for every record in every *other* collection, and
// it has to be hand-written here and mirrored in the hosted server's runtime DDL
// to keep the two in the parity this file promises. Six milliseconds on a
// human-triggered MCP call does not buy that. Revisit if entries ever become
// machine-generated rather than hand-logged, which is what would change the
// cardinality by the order of magnitude that justifies an index.
