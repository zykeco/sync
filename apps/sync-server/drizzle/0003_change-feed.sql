CREATE TABLE `record_tombstones` (
	`collection` text NOT NULL,
	`id` blob NOT NULL,
	`change_seq` integer NOT NULL,
	`deleted_at` integer NOT NULL,
	PRIMARY KEY(`collection`, `id`)
);
--> statement-breakpoint
CREATE INDEX `record_tombstones_seq_idx` ON `record_tombstones` (`change_seq`);--> statement-breakpoint
CREATE TABLE `store_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `records` ADD `change_seq` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `records_change_seq_idx` ON `records` (`change_seq`);--> statement-breakpoint
-- Hand-written, appended after drizzle-kit generate: the CHANGE_FEED_INSTALL
-- statements of @zykeco/server-core (change-feed.ts), verbatim. They seed
-- store_meta, backfill change_seq and install the triggers drizzle-kit cannot
-- codegen. test/stores/change-feed.test.ts checks they stay identical.
INSERT OR IGNORE INTO store_meta (key, value) VALUES
  ('change_seq', 0),
  ('epoch', ((abs(random()) % 9007199254740991) + 1)),
  ('pruned_through', 0);--> statement-breakpoint
UPDATE records SET change_seq = ordered.n
FROM (
  SELECT rowid AS rid, row_number() OVER (ORDER BY synced_at, collection, id) AS n FROM records
) AS ordered
WHERE ordered.rid = records.rowid;--> statement-breakpoint
UPDATE store_meta SET value = (SELECT count(*) FROM records) WHERE key = 'change_seq';--> statement-breakpoint
CREATE TRIGGER records_change_feed_insert AFTER INSERT ON records
BEGIN
  UPDATE store_meta SET value = value + 1 WHERE key = 'change_seq';
  UPDATE records SET change_seq = (SELECT value FROM store_meta WHERE key = 'change_seq') WHERE rowid = NEW.rowid;
  DELETE FROM record_tombstones WHERE collection = NEW.collection AND id = NEW.id;
END;--> statement-breakpoint
CREATE TRIGGER records_change_feed_update
AFTER UPDATE OF updated_at, payload_version, payload, attachment ON records
BEGIN
  UPDATE store_meta SET value = value + 1 WHERE key = 'change_seq';
  UPDATE records SET change_seq = (SELECT value FROM store_meta WHERE key = 'change_seq') WHERE rowid = NEW.rowid;
END;--> statement-breakpoint
CREATE TRIGGER records_change_feed_delete AFTER DELETE ON records
WHEN NOT EXISTS (SELECT 1 FROM store_meta WHERE key = 'wiping')
BEGIN
  UPDATE store_meta SET value = value + 1 WHERE key = 'change_seq';
  INSERT OR REPLACE INTO record_tombstones (collection, id, change_seq, deleted_at)
  VALUES (OLD.collection, OLD.id, (SELECT value FROM store_meta WHERE key = 'change_seq'), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;