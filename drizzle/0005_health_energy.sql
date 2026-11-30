CREATE TABLE `activity` (
	`user_id` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`started_at` integer NOT NULL,
	`date` text NOT NULL,
	`minutes` integer NOT NULL,
	`intensity` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`plan_item` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `activity_user_started_idx` ON `activity` (`user_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `daily_checkin` (
	`user_id` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`energy` integer NOT NULL,
	`mood` integer NOT NULL,
	`sleep` integer NOT NULL,
	`ill` text DEFAULT 'none' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_checkin_user_date_idx` ON `daily_checkin` (`user_id`,`date`);--> statement-breakpoint
CREATE TABLE `plan_week` (
	`user_id` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`week_start` text NOT NULL,
	`targets` text NOT NULL,
	`queue` text NOT NULL,
	`reasons` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_week_user_week_idx` ON `plan_week` (`user_id`,`week_start`);--> statement-breakpoint
CREATE TABLE `user_profile` (
	`user_id` text PRIMARY KEY NOT NULL,
	`goal` text DEFAULT 'strength' NOT NULL,
	`health` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `exercise` ADD `name_sv` text;--> statement-breakpoint
ALTER TABLE `exercise` ADD `instructions_sv` text;--> statement-breakpoint
ALTER TABLE `session_exercise` ADD `slot` text;--> statement-breakpoint
ALTER TABLE `session_exercise` ADD `effort` text;--> statement-breakpoint
ALTER TABLE `session` ADD `plan_item` text;--> statement-breakpoint
ALTER TABLE `set_log` ADD `band` text;--> statement-breakpoint
ALTER TABLE `set_log` ADD `seconds` integer;--> statement-breakpoint
ALTER TABLE `set_log` ADD `target_seconds` integer;