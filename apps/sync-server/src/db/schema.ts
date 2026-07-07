import { blob, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
    id: integer('id').notNull(),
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
  },
  (t) => ({
    pk: primaryKey({ columns: [t.collection, t.id] }),
  }),
);

// Read-path indexes live in the migration SQL, hand-written, because drizzle-kit
// cannot codegen `json_extract(...)` expression indexes (it splits the call at
// the comma). They are composite `(collection, <json key>)` and NOT partial:
// the MCP queries bind `collection = ?`, and SQLite can't prove a bound
// parameter satisfies a partial `WHERE collection = '…'` predicate, so a partial
// index would never be used. A composite index's leading `collection` column
// handles the equality and the expression column serves the range + ORDER BY.
// Only the high-cardinality collections (heart_rate_minute, activities) are
// indexed; see drizzle/0000_*.sql. Keep these in sync if the hot read keys change.
