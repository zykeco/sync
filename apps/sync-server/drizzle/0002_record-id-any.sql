PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_records` (
	`collection` text NOT NULL,
	`id` blob NOT NULL,
	`updated_at` integer NOT NULL,
	`payload_version` integer DEFAULT 1 NOT NULL,
	`payload` text NOT NULL,
	`attachment` text,
	`synced_at` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`collection`, `id`)
);
--> statement-breakpoint
INSERT INTO `__new_records`("collection", "id", "updated_at", "payload_version", "payload", "attachment", "synced_at") SELECT "collection", "id", "updated_at", "payload_version", "payload", "attachment", "synced_at" FROM `records`;--> statement-breakpoint
DROP TABLE `records`;--> statement-breakpoint
ALTER TABLE `__new_records` RENAME TO `records`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
-- Hand-written: the rebuild above drops the expression indexes from 0000, and
-- drizzle-kit can't codegen json_extract() indexes. Same definitions as 0000.
CREATE INDEX `records_hr_minute_idx` ON `records` (collection, json_extract(payload, '$.minuteStartUtc'));--> statement-breakpoint
CREATE INDEX `records_activity_started_idx` ON `records` (collection, json_extract(payload, '$.startedAtUtc'));