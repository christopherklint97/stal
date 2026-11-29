CREATE TABLE `exercise_muscle` (
	`exercise_id` text NOT NULL,
	`muscle` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY(`exercise_id`, `muscle`, `role`),
	FOREIGN KEY (`exercise_id`) REFERENCES `exercise`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `exercise_muscle_muscle_idx` ON `exercise_muscle` (`muscle`);--> statement-breakpoint
CREATE TABLE `exercise` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`category` text DEFAULT 'strength' NOT NULL,
	`equipment` text,
	`load_type` text DEFAULT 'other' NOT NULL,
	`mechanic` text,
	`force` text,
	`level` text,
	`instructions` text DEFAULT '[]' NOT NULL,
	`source` text DEFAULT 'custom' NOT NULL,
	`source_ref` text,
	`licence` text,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `exercise_name_idx` ON `exercise` (`name`);--> statement-breakpoint
CREATE TABLE `personal_record` (
	`id` text PRIMARY KEY NOT NULL,
	`exercise_id` text NOT NULL,
	`kind` text NOT NULL,
	`reps` integer,
	`value` real NOT NULL,
	`previous_value` real,
	`weight_kg` real NOT NULL,
	`set_log_id` text NOT NULL,
	`session_id` text NOT NULL,
	`achieved_at` integer NOT NULL,
	FOREIGN KEY (`exercise_id`) REFERENCES `exercise`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`set_log_id`) REFERENCES `set_log`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `personal_record_exercise_idx` ON `personal_record` (`exercise_id`,`kind`);--> statement-breakpoint
CREATE TABLE `session_exercise` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`exercise_id` text NOT NULL,
	`position` integer NOT NULL,
	`superset_group` text,
	`rest_seconds` integer DEFAULT 120 NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`replaced_exercise_id` text,
	`target_sets` integer,
	`target_rep_min` integer,
	`target_rep_max` integer,
	`target_rir` real,
	`target_load_kg` real,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`exercise_id`) REFERENCES `exercise`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `session_exercise_session_idx` ON `session_exercise` (`session_id`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`routine_id` text,
	`programme_id` text,
	`title` text NOT NULL,
	`kind` text DEFAULT 'strength' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`tz` text DEFAULT 'UTC' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`session_rpe` real,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routine`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`programme_id`) REFERENCES `programme`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `session_started_idx` ON `session` (`started_at`);--> statement-breakpoint
CREATE TABLE `set_log` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`session_exercise_id` text NOT NULL,
	`exercise_id` text NOT NULL,
	`position` integer NOT NULL,
	`set_type` text DEFAULT 'working' NOT NULL,
	`weight_kg` real,
	`reps` integer,
	`rpe` real,
	`rir` real,
	`completed_at` integer,
	`notes` text DEFAULT '' NOT NULL,
	`target_reps` integer,
	`target_weight_kg` real,
	`target_rir` real,
	`e1rm_kg` real,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_exercise_id`) REFERENCES `session_exercise`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`exercise_id`) REFERENCES `exercise`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `set_log_session_idx` ON `set_log` (`session_id`);--> statement-breakpoint
CREATE INDEX `set_log_exercise_idx` ON `set_log` (`exercise_id`,`completed_at`);--> statement-breakpoint
CREATE TABLE `mesocycle` (
	`id` text PRIMARY KEY NOT NULL,
	`programme_id` text NOT NULL,
	`idx` integer NOT NULL,
	`phase` text NOT NULL,
	`start_week` integer NOT NULL,
	`weeks` integer NOT NULL,
	`rules` text NOT NULL,
	FOREIGN KEY (`programme_id`) REFERENCES `programme`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mesocycle_programme_idx` ON `mesocycle` (`programme_id`);--> statement-breakpoint
CREATE TABLE `programme` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`days_per_week` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text DEFAULT 'generator' NOT NULL,
	`start_date` text NOT NULL,
	`config` text NOT NULL,
	`rationale` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `routine_exercise` (
	`id` text PRIMARY KEY NOT NULL,
	`routine_id` text NOT NULL,
	`exercise_id` text NOT NULL,
	`position` integer NOT NULL,
	`superset_group` text,
	`sets` integer DEFAULT 3 NOT NULL,
	`rep_min` integer DEFAULT 8 NOT NULL,
	`rep_max` integer DEFAULT 12 NOT NULL,
	`target_rir` real,
	`target_load_kg` real,
	`rest_seconds` integer DEFAULT 120 NOT NULL,
	`warmup` integer DEFAULT false NOT NULL,
	`role` text DEFAULT 'accessory' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routine`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`exercise_id`) REFERENCES `exercise`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `routine_exercise_routine_idx` ON `routine_exercise` (`routine_id`);--> statement-breakpoint
CREATE TABLE `routine` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`programme_id` text,
	`mesocycle_id` text,
	`week` integer,
	`day` integer,
	`position` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`programme_id`) REFERENCES `programme`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`mesocycle_id`) REFERENCES `mesocycle`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `routine_programme_idx` ON `routine` (`programme_id`,`week`,`day`);--> statement-breakpoint
CREATE TABLE `app_setting` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `push_subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`user_agent` text,
	`created_at` integer NOT NULL,
	`last_ok_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_subscription_endpoint_unique` ON `push_subscription` (`endpoint`);--> statement-breakpoint
CREATE TABLE `rest_timer` (
	`id` text PRIMARY KEY NOT NULL,
	`ends_at` integer NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`session_id` text,
	`created_at` integer NOT NULL,
	`sent_at` integer,
	`cancelled_at` integer
);
