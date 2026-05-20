CREATE TABLE `daily_stress_burden` (
	`id` integer PRIMARY KEY NOT NULL,
	`iso_date` text NOT NULL,
	`timezone` text NOT NULL,
	`intervals_relaxed` integer NOT NULL,
	`intervals_balanced` integer NOT NULL,
	`intervals_elevated` integer NOT NULL,
	`intervals_high` integer NOT NULL,
	`intervals_scored` integer NOT NULL,
	`mean_score` real NOT NULL,
	`peak_score` real NOT NULL,
	`peak_score_utc` integer NOT NULL,
	`stress_burden` real NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dsb_unique_date_idx` ON `daily_stress_burden` (`iso_date`);--> statement-breakpoint
CREATE TABLE `heart_rate_minute` (
	`id` integer PRIMARY KEY NOT NULL,
	`minute_start_utc` integer NOT NULL,
	`bpm_mean` real NOT NULL,
	`bpm_min` integer NOT NULL,
	`bpm_max` integer NOT NULL,
	`sample_count` integer NOT NULL,
	`device_id` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `hrm_minute_idx` ON `heart_rate_minute` (`minute_start_utc`);--> statement-breakpoint
CREATE UNIQUE INDEX `hrm_unique_minute_per_device_idx` ON `heart_rate_minute` (`minute_start_utc`,`device_id`);--> statement-breakpoint
CREATE INDEX `hrm_device_updated_idx` ON `heart_rate_minute` (`device_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `hr_zone_history` (
	`id` integer PRIMARY KEY NOT NULL,
	`effective_from_iso_date` text NOT NULL,
	`zone1` integer NOT NULL,
	`zone2` integer NOT NULL,
	`zone3` integer NOT NULL,
	`zone4` integer NOT NULL,
	`zone5` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `hrzh_unique_effective_idx` ON `hr_zone_history` (`effective_from_iso_date`);--> statement-breakpoint
CREATE TABLE `user_profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`birth_date` text NOT NULL,
	`height` real NOT NULL,
	`weight` real NOT NULL,
	`biological_gender` text NOT NULL,
	`max_heart_rate` integer,
	`max_heart_rate_manually` integer,
	`resting_heart_rate` integer,
	`vo2_max` real,
	`heart_rate_zones_manually` integer,
	`hr_zone_1` integer,
	`hr_zone_2` integer,
	`hr_zone_3` integer,
	`hr_zone_4` integer,
	`hr_zone_5` integer,
	`training_background` text,
	`typical_day` text,
	`sleep_goal_minutes` integer,
	`data_retention_level` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "user_profile_singleton" CHECK("user_profile"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `user_timezones` (
	`id` integer PRIMARY KEY NOT NULL,
	`timezone` text NOT NULL,
	`type` text NOT NULL,
	`utc_offset_minutes` integer NOT NULL,
	`effective_from` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `user_tz_effective_from_idx` ON `user_timezones` (`effective_from`);