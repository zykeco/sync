CREATE TABLE `blobs` (
	`id` text PRIMARY KEY NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`bytes` blob NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `daily_metrics` (
	`id` integer PRIMARY KEY NOT NULL,
	`iso_date` text NOT NULL,
	`metric_key` text NOT NULL,
	`value` real NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dm_natural_key_idx` ON `daily_metrics` (`iso_date`,`metric_key`);--> statement-breakpoint
CREATE TABLE `sleep_sessions` (
	`id` integer PRIMARY KEY NOT NULL,
	`iso_date` text NOT NULL,
	`updated_at` integer NOT NULL,
	`payload_version` integer DEFAULT 1 NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `weekly_metrics` (
	`id` integer PRIMARY KEY NOT NULL,
	`week_start_iso_date` text NOT NULL,
	`metric_key` text NOT NULL,
	`value` real NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wm_natural_key_idx` ON `weekly_metrics` (`week_start_iso_date`,`metric_key`);