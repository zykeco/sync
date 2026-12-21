/**
 * The change feed of a `records` store: a monotonic per-store sequence that
 * stamps every row a write really changed, plus a tombstone for every deleted
 * row. It is what the REST change feed and the webhook dispatcher read.
 *
 * Every server that keeps a `records` table applies exactly this SQL, so the
 * feed behaves the same on the self-hosted server (Drizzle migrations) and on
 * the hosted backend (one SQLite file per user, runtime DDL).
 *
 * How it works:
 *
 * - `store_meta` holds the counter (`change_seq`), the store's random `epoch`
 *   and the highest sequence of a pruned tombstone (`pruned_through`).
 * - Triggers stamp `records.change_seq` with the next counter value after an
 *   insert, and after an update of the row's data. They run inside the write's
 *   own transaction and need no change to the store code.
 * - A row the last-write-wins guard skips (`ON CONFLICT ... DO UPDATE ... WHERE`
 *   false) is not updated, so it fires no trigger and does not advance the
 *   sequence. Only real changes appear in the feed.
 * - A delete leaves a tombstone with the next counter value; inserting the same
 *   key again removes it.
 * - A wipe (`CHANGE_FEED_WIPE_BEGIN`, the store's own `DELETE FROM records`,
 *   `CHANGE_FEED_WIPE_END`, in one transaction) writes no tombstones, clears the
 *   existing ones and draws a new epoch. A cursor carries the epoch it was read
 *   in, so a reader holding a cursor from before the wipe learns that it must
 *   start over. The counter keeps counting.
 * - Tombstones older than the retention are pruned; `pruned_through` then tells
 *   a reader whose cursor is older than the oldest kept tombstone that it may
 *   have missed deletions and must start over.
 * - Since version 2 a tombstone keeps the metric key of the deleted row
 *   (`metric_key`), so a reader limited by data sharing can be told the
 *   deletions of the metric groups it may see, and only those, even for rows
 *   whose id names no key (the old app's integer ids). See
 *   {@link CHANGE_FEED_UPGRADE_V2}.
 */

/**
 * Version of the change feed DDL, for servers that apply it at runtime. A store
 * of version 1 is upgraded with {@link CHANGE_FEED_UPGRADE_V2}.
 */
export const CHANGE_FEED_SCHEMA_VERSION = 2;

/** `store_meta` keys. */
export const STORE_META_CHANGE_SEQ = 'change_seq';
export const STORE_META_EPOCH = 'epoch';
export const STORE_META_PRUNED_THROUGH = 'pruned_through';
/** Present only while a wipe runs: the delete trigger writes no tombstones then. */
export const STORE_META_WIPING = 'wiping';

/** How long a tombstone is kept: 90 days. */
export const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** Milliseconds since the Unix epoch in SQL, without `unixepoch('subsec')` (SQLite 3.42+). */
const NOW_MS_SQL = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

/**
 * A random epoch that a JavaScript number holds exactly (1 to 2^53 - 1): libsql
 * refuses to read an integer beyond that as a number.
 */
const RANDOM_EPOCH_SQL = '((abs(random()) % 9007199254740991) + 1)';

const NEXT_SEQ_SQL = `UPDATE store_meta SET value = value + 1 WHERE key = '${STORE_META_CHANGE_SEQ}'`;
const CURRENT_SEQ_SQL = `(SELECT value FROM store_meta WHERE key = '${STORE_META_CHANGE_SEQ}')`;

/**
 * The tables, column and indexes of the change feed, version 1 (version 2
 * adds {@link CHANGE_FEED_V2_TABLES}). A server whose schema is managed by
 * Drizzle declares these in its schema and lets drizzle-kit generate them; it
 * must produce the same structure.
 */
export const CHANGE_FEED_TABLES: readonly string[] = [
  'ALTER TABLE records ADD COLUMN change_seq integer DEFAULT 0 NOT NULL',
  'CREATE INDEX records_change_seq_idx ON records (change_seq)',
  `CREATE TABLE record_tombstones (
  collection text NOT NULL,
  id blob NOT NULL,
  change_seq integer NOT NULL,
  deleted_at integer NOT NULL,
  PRIMARY KEY (collection, id)
)`,
  'CREATE INDEX record_tombstones_seq_idx ON record_tombstones (change_seq)',
  `CREATE TABLE store_meta (
  key text PRIMARY KEY NOT NULL,
  value integer NOT NULL
)`,
];

/**
 * Seeds `store_meta`, gives existing rows a sequence in the order they were
 * received, and installs the triggers of version 1 (version 2 replaces the
 * delete trigger, {@link CHANGE_FEED_V2_INSTALL}). Runs after `CHANGE_FEED_TABLES`; a
 * Drizzle-managed server appends these statements verbatim to the migration
 * drizzle-kit generated for the tables.
 */
export const CHANGE_FEED_INSTALL: readonly string[] = [
  `INSERT OR IGNORE INTO store_meta (key, value) VALUES
  ('${STORE_META_CHANGE_SEQ}', 0),
  ('${STORE_META_EPOCH}', ${RANDOM_EPOCH_SQL}),
  ('${STORE_META_PRUNED_THROUGH}', 0)`,
  // Backfill: rows written before the feed existed, in the order they arrived.
  `UPDATE records SET change_seq = ordered.n
FROM (
  SELECT rowid AS rid, row_number() OVER (ORDER BY synced_at, collection, id) AS n FROM records
) AS ordered
WHERE ordered.rid = records.rowid`,
  `UPDATE store_meta SET value = (SELECT count(*) FROM records) WHERE key = '${STORE_META_CHANGE_SEQ}'`,
  `CREATE TRIGGER records_change_feed_insert AFTER INSERT ON records
BEGIN
  ${NEXT_SEQ_SQL};
  UPDATE records SET change_seq = ${CURRENT_SEQ_SQL} WHERE rowid = NEW.rowid;
  DELETE FROM record_tombstones WHERE collection = NEW.collection AND id = NEW.id;
END`,
  `CREATE TRIGGER records_change_feed_update
AFTER UPDATE OF updated_at, payload_version, payload, attachment ON records
BEGIN
  ${NEXT_SEQ_SQL};
  UPDATE records SET change_seq = ${CURRENT_SEQ_SQL} WHERE rowid = NEW.rowid;
END`,
  `CREATE TRIGGER records_change_feed_delete AFTER DELETE ON records
WHEN NOT EXISTS (SELECT 1 FROM store_meta WHERE key = '${STORE_META_WIPING}')
BEGIN
  ${NEXT_SEQ_SQL};
  INSERT OR REPLACE INTO record_tombstones (collection, id, change_seq, deleted_at)
  VALUES (OLD.collection, OLD.id, ${CURRENT_SEQ_SQL}, ${NOW_MS_SQL});
END`,
];

/**
 * The metric key of the deleted row (`OLD`) as SQL, mirroring `metricKeySql`
 * of `sharing.ts` and `groupOfRecord`: the payload's `metricKey` when it is
 * text, else the text id up to its last `:`, else `''` (the row names no key).
 * Never NULL, so NULL in `record_tombstones.metric_key` means only one thing:
 * the tombstone was written before version 2. A payload that is not valid JSON
 * falls back to the id instead of failing the delete.
 */
const OLD_ID_HEAD_SQL = "rtrim(OLD.id, replace(OLD.id, ':', ''))";
const OLD_METRIC_KEY_SQL = `coalesce(
    CASE WHEN json_valid(OLD.payload) THEN
      CASE WHEN json_type(OLD.payload, '$.metricKey') = 'text'
      THEN json_extract(OLD.payload, '$.metricKey') END
    END,
    CASE WHEN typeof(OLD.id) = 'text' AND length(${OLD_ID_HEAD_SQL}) > 1
    THEN substr(${OLD_ID_HEAD_SQL}, 1, length(${OLD_ID_HEAD_SQL}) - 1) END,
    ''
  )`;

/**
 * Version 2, the column: `record_tombstones.metric_key`. A server whose schema
 * is managed by Drizzle declares it in its schema and lets drizzle-kit
 * generate it.
 */
export const CHANGE_FEED_V2_TABLES: readonly string[] = [
  'ALTER TABLE record_tombstones ADD COLUMN metric_key text',
];

/**
 * Version 2, the trigger: the delete trigger also writes the deleted row's
 * metric key. Runs after {@link CHANGE_FEED_V2_TABLES}; a Drizzle-managed
 * server appends these statements verbatim to the migration drizzle-kit
 * generated for the column.
 */
export const CHANGE_FEED_V2_INSTALL: readonly string[] = [
  'DROP TRIGGER IF EXISTS records_change_feed_delete',
  `CREATE TRIGGER records_change_feed_delete AFTER DELETE ON records
WHEN NOT EXISTS (SELECT 1 FROM store_meta WHERE key = '${STORE_META_WIPING}')
BEGIN
  ${NEXT_SEQ_SQL};
  INSERT OR REPLACE INTO record_tombstones (collection, id, change_seq, deleted_at, metric_key)
  VALUES (OLD.collection, OLD.id, ${CURRENT_SEQ_SQL}, ${NOW_MS_SQL}, ${OLD_METRIC_KEY_SQL});
END`,
];

/**
 * Upgrades a store of version 1 (`CHANGE_FEED_TABLES` and
 * `CHANGE_FEED_INSTALL` alone) to version 2, in one transaction. Not
 * idempotent (`ADD COLUMN`): run it once, when `record_tombstones` has no
 * `metric_key` column, and before any change feed read or webhook dispatch on
 * the store (the data API's change feed and dispatcher select the column, so
 * they fail on a version 1 store, full access included). Tombstones written
 * before keep `metric_key` NULL: their key is gone with the row, so a reader
 * limited to some groups is told of them only when the id names a key (the
 * data API's change feed).
 */
export const CHANGE_FEED_UPGRADE_V2: readonly string[] = [
  ...CHANGE_FEED_V2_TABLES,
  ...CHANGE_FEED_V2_INSTALL,
];

/** Everything a store without a change feed needs, in order, in one transaction. */
export const CHANGE_FEED_MIGRATION: readonly string[] = [
  ...CHANGE_FEED_TABLES,
  ...CHANGE_FEED_INSTALL,
  ...CHANGE_FEED_UPGRADE_V2,
];

/** Run before the store's `DELETE FROM records` of a wipe, in the same transaction. */
export const CHANGE_FEED_WIPE_BEGIN: readonly string[] = [
  `INSERT OR REPLACE INTO store_meta (key, value) VALUES ('${STORE_META_WIPING}', 1)`,
];

/** Run after the store's `DELETE FROM records` of a wipe, in the same transaction. */
export const CHANGE_FEED_WIPE_END: readonly string[] = [
  'DELETE FROM record_tombstones',
  `UPDATE store_meta SET value = 0 WHERE key = '${STORE_META_PRUNED_THROUGH}'`,
  `UPDATE store_meta SET value = ${RANDOM_EPOCH_SQL} WHERE key = '${STORE_META_EPOCH}'`,
  `DELETE FROM store_meta WHERE key = '${STORE_META_WIPING}'`,
];

/**
 * Prunes tombstones deleted before the cutoff (`?` = Unix ms, bound twice: once
 * per statement) and records the highest pruned sequence. Run both statements
 * in one transaction, typically with `Date.now() - TOMBSTONE_RETENTION_MS`.
 */
export const CHANGE_FEED_PRUNE_TOMBSTONES: readonly string[] = [
  `UPDATE store_meta SET value = max(value, (
  SELECT coalesce(max(change_seq), 0) FROM record_tombstones WHERE deleted_at < ?
)) WHERE key = '${STORE_META_PRUNED_THROUGH}'`,
  'DELETE FROM record_tombstones WHERE deleted_at < ?',
];
