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
	`type` text NOT NULL,
	`iso_date` text NOT NULL,
	`sleep_onset_s` integer NOT NULL,
	`wake_time_s` integer NOT NULL,
	`total_in_bed_s` integer NOT NULL,
	`total_sleep_s` integer NOT NULL,
	`waso_s` integer NOT NULL,
	`sleep_efficiency` real NOT NULL,
	`restorative_sleep_s` integer DEFAULT 0 NOT NULL,
	`cycles_json` text NOT NULL,
	`binary_model_version` text,
	`stages_model_version` text,
	`is_manual` integer DEFAULT 0 NOT NULL,
	`sleep_deficit_s` integer,
	`sleep_consistency_pct` integer,
	`sleep_stress_burden` real,
	`sleep_score` integer,
	`sleep_score_confidence` text,
	`sleep_score_active_components_json` text,
	`sleep_score_valid_nights` integer,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`received_at_ms` integer NOT NULL,
	PRIMARY KEY(`type`, `iso_date`),
	CONSTRAINT "ss_efficiency_range" CHECK("sleep_sessions"."sleep_efficiency" >= 0 AND "sleep_sessions"."sleep_efficiency" <= 1),
	CONSTRAINT "ss_durations_nonneg" CHECK("sleep_sessions"."total_in_bed_s" >= 0 AND "sleep_sessions"."total_sleep_s" >= 0 AND "sleep_sessions"."waso_s" >= 0),
	CONSTRAINT "ss_wake_after_onset" CHECK("sleep_sessions"."wake_time_s" >= "sleep_sessions"."sleep_onset_s"),
	CONSTRAINT "ss_is_manual_bool" CHECK("sleep_sessions"."is_manual" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `ss_received_at_idx` ON `sleep_sessions` (`received_at_ms`);--> statement-breakpoint
CREATE INDEX `ss_iso_date_idx` ON `sleep_sessions` (`iso_date`);--> statement-breakpoint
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