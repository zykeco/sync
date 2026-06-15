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
CREATE INDEX `records_hr_minute_idx` ON `records` (json_extract(payload, '$.minuteStartUtc')) WHERE collection = 'heart_rate_minute';--> statement-breakpoint
CREATE INDEX `records_activity_started_idx` ON `records` (json_extract(payload, '$.startedAtUtc')) WHERE collection = 'activities';
