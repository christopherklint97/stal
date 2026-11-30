CREATE TABLE `fit_file` (
	`id` text PRIMARY KEY NOT NULL,
	`sha256` text NOT NULL,
	`filename` text NOT NULL,
	`size` integer NOT NULL,
	`data` blob NOT NULL,
	`source` text DEFAULT 'fit' NOT NULL,
	`parsed_at` integer,
	`error` text,
	`run_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fit_file_sha256_unique` ON `fit_file` (`sha256`);--> statement-breakpoint
CREATE TABLE `health_metric` (
	`date` text NOT NULL,
	`kind` text NOT NULL,
	`value` real NOT NULL,
	`source` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `health_metric_key` ON `health_metric` (`date`,`kind`,`source`);--> statement-breakpoint
CREATE TABLE `pain_checkin` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`kind` text NOT NULL,
	`score` integer NOT NULL,
	`area` text,
	`limp` integer DEFAULT false NOT NULL,
	`swelling` integer DEFAULT false NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `run`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pain_checkin_run_kind_idx` ON `pain_checkin` (`run_id`,`kind`);--> statement-breakpoint
CREATE TABLE `run_plan` (
	`id` text PRIMARY KEY NOT NULL,
	`goal` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`start_date` text NOT NULL,
	`race_date` text,
	`config` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `run` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`started_at` integer NOT NULL,
	`tz` text DEFAULT 'UTC' NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`planned_key` text,
	`distance_m` real,
	`duration_s` real NOT NULL,
	`moving_s` real,
	`avg_hr` integer,
	`max_hr` integer,
	`avg_cadence` integer,
	`rpe` integer,
	`elevation_gain_m` real,
	`external_id` text,
	`fit_file_id` text,
	`laps` text,
	`series` text,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `run_started_idx` ON `run` (`started_at`);--> statement-breakpoint
CREATE INDEX `run_external_idx` ON `run` (`external_id`);