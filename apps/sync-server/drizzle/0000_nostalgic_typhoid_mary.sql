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
	`iso_date` text NOT NULL,
	`metric_key` text NOT NULL,
	`value` real NOT NULL,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`received_at_ms` integer NOT NULL,
	PRIMARY KEY(`iso_date`, `metric_key`)
);
--> statement-breakpoint
CREATE INDEX `dm_received_at_idx` ON `daily_metrics` (`received_at_ms`);--> statement-breakpoint
CREATE INDEX `dm_metric_date_idx` ON `daily_metrics` (`metric_key`,`iso_date`);--> statement-breakpoint
CREATE TABLE `sleep_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`iso_date` text NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`deleted_at_ms` integer,
	`received_at_ms` integer NOT NULL,
	`payload_version` integer DEFAULT 1 NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ss_iso_date_idx` ON `sleep_sessions` (`iso_date`);--> statement-breakpoint
CREATE INDEX `ss_received_at_idx` ON `sleep_sessions` (`received_at_ms`);--> statement-breakpoint
CREATE TABLE `weekly_metrics` (
	`week_start_iso_date` text NOT NULL,
	`metric_key` text NOT NULL,
	`value` real NOT NULL,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`received_at_ms` integer NOT NULL,
	PRIMARY KEY(`week_start_iso_date`, `metric_key`)
);
--> statement-breakpoint
CREATE INDEX `wm_received_at_idx` ON `weekly_metrics` (`received_at_ms`);--> statement-breakpoint
CREATE INDEX `wm_metric_week_idx` ON `weekly_metrics` (`metric_key`,`week_start_iso_date`);