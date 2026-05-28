CREATE TABLE `activities` (
	`id` integer PRIMARY KEY NOT NULL,
	`type` text,
	`source` text NOT NULL,
	`started_at_utc` integer NOT NULL,
	`ended_at_utc` integer NOT NULL,
	`title` text,
	`notes` text,
	`s_rpe` integer,
	`feeling_before` integer,
	`feeling_after` integer,
	`device_id` text,
	`indoor_outdoor` text,
	`avg_bpm` real,
	`max_bpm` real,
	`min_bpm` real,
	`hr_sample_count` integer,
	`trimp` real,
	`cardio_load` real,
	`movement_load` real,
	`load_score` real,
	`hr_spikes` integer,
	`calories` real,
	`hr_zone_distribution` text,
	`accel_energy_total` real,
	`recovery_hr_bpm` real,
	`distance_meters` real,
	`avg_pace_sec_per_km` real,
	`elevation_gain_meters` real,
	`weather_temp_celsius` real,
	`weather_humidity_pct` real,
	`weather_condition` text,
	`weather_wind_speed_ms` real,
	`is_deleted` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `act_updated_idx` ON `activities` (`updated_at`);--> statement-breakpoint
CREATE INDEX `act_is_deleted_idx` ON `activities` (`is_deleted`);--> statement-breakpoint
CREATE TABLE `activity_heart_rate` (
	`id` integer PRIMARY KEY NOT NULL,
	`activity_id` integer NOT NULL,
	`offset_ms` integer NOT NULL,
	`bpm` real NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ahr_activity_idx` ON `activity_heart_rate` (`activity_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ahr_unique_activity_offset_idx` ON `activity_heart_rate` (`activity_id`,`offset_ms`);