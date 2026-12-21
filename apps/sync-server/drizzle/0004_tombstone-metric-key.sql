ALTER TABLE `record_tombstones` ADD `metric_key` text;--> statement-breakpoint
-- Hand-written, appended after drizzle-kit generate: the CHANGE_FEED_V2_INSTALL
-- statements of @zykeco/server-core (change-feed.ts), verbatim. They replace the
-- delete trigger with one that keeps the deleted row's metric key, which
-- drizzle-kit cannot codegen. test/stores/change-feed.test.ts checks they stay identical.
DROP TRIGGER IF EXISTS records_change_feed_delete;--> statement-breakpoint
CREATE TRIGGER records_change_feed_delete AFTER DELETE ON records
WHEN NOT EXISTS (SELECT 1 FROM store_meta WHERE key = 'wiping')
BEGIN
  UPDATE store_meta SET value = value + 1 WHERE key = 'change_seq';
  INSERT OR REPLACE INTO record_tombstones (collection, id, change_seq, deleted_at, metric_key)
  VALUES (OLD.collection, OLD.id, (SELECT value FROM store_meta WHERE key = 'change_seq'), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), coalesce(
    CASE WHEN json_valid(OLD.payload) THEN
      CASE WHEN json_type(OLD.payload, '$.metricKey') = 'text'
      THEN json_extract(OLD.payload, '$.metricKey') END
    END,
    CASE WHEN typeof(OLD.id) = 'text' AND length(rtrim(OLD.id, replace(OLD.id, ':', ''))) > 1
    THEN substr(rtrim(OLD.id, replace(OLD.id, ':', '')), 1, length(rtrim(OLD.id, replace(OLD.id, ':', ''))) - 1) END,
    ''
  ));
END;
