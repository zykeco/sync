-- Single fresh migration. The schemaless `records` store has no migration path
-- from the old per-entity schema — cutover is drop-the-DB-and-resync (single
-- user) — so prior migration history was intentionally reset rather than chained.
CREATE TABLE `blobs` (
	`id` text PRIMARY KEY NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`bytes` blob NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `records` (
	`collection` text NOT NULL,
	`id` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`payload_version` integer DEFAULT 1 NOT NULL,
	`payload` text NOT NULL,
	`attachment` text,
	PRIMARY KEY(`collection`, `id`)
);
--> statement-breakpoint
-- Hand-written: drizzle-kit can't codegen json_extract() expression indexes.
-- Composite (collection, expr), NOT partial — see db/schema.ts for the rationale.
CREATE INDEX `records_hr_minute_idx` ON `records` (collection, json_extract(payload, '$.minuteStartUtc'));--> statement-breakpoint
CREATE INDEX `records_activity_started_idx` ON `records` (collection, json_extract(payload, '$.startedAtUtc'));
