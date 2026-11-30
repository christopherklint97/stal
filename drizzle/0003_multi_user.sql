-- Multi-user (hand-edited after drizzle-kit generate). Additive only: no table rebuilds, so no
-- `PRAGMA foreign_keys=OFF` + `__new_` copies that could cascade-delete inside the transaction.
-- 1. `users` and a placeholder owner (username "owner", no password: login is impossible until
--    scripts/user.ts sets one). Every existing row belongs to the owner.
-- 2. `user_id` is added NULLABLE to every personal table (SQLite can't ADD a NOT NULL column
--    with REFERENCES to a table with rows); the app's schema types it NOT NULL and every
--    insert sets it. Then all rows are backfilled to the owner.
-- 3. Per-user settings move from `app_setting` to `user_setting`; hidden exercises move from
--    the global `archived` flag to `user_exercise_pref`; custom exercises get their owner.
-- 4. Unique keys that must be per user (FIT file hash, health metric day) are re-created with
--    `user_id` first, after the backfill.
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`display_name` text DEFAULT '' NOT NULL,
	`password_hash` text,
	`role` text DEFAULT 'member' NOT NULL,
	`locale` text,
	`password_changed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);
--> statement-breakpoint
INSERT INTO `users` (`id`, `username`, `display_name`, `password_hash`, `role`, `created_at`, `updated_at`)
SELECT lower(hex(randomblob(16))), 'owner', '', NULL, 'owner', CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM `users` WHERE `role` = 'owner');
--> statement-breakpoint
CREATE TABLE `auth_session` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`user_agent` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `user_exercise_pref` (
	`user_id` text NOT NULL,
	`exercise_id` text NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`user_id`, `exercise_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `user_setting` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`user_id`, `key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
DROP INDEX `fit_file_sha256_unique`;
--> statement-breakpoint
DROP INDEX `health_metric_key`;
--> statement-breakpoint
ALTER TABLE `fit_file` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `health_metric` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `exercise` ADD `owner_user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `ai_call` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `coach_conversation` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `coach_draft` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `coach_message` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `coach_review` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `pain_flag` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `personal_record` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `session_exercise` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `session` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `set_log` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `mesocycle` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `programme` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `routine_exercise` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `routine` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `push_subscription` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `rest_timer` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `pain_checkin` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `run_plan` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE `run` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
UPDATE `fit_file` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `health_metric` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `ai_call` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `coach_conversation` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `coach_draft` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `coach_message` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `coach_review` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `pain_flag` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `personal_record` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `session_exercise` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `session` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `set_log` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `mesocycle` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `programme` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `routine_exercise` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `routine` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `push_subscription` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `rest_timer` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `pain_checkin` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `run_plan` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `run` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `user_id` IS NULL;
--> statement-breakpoint
UPDATE `exercise` SET `owner_user_id` = (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1) WHERE `source` = 'custom' AND `owner_user_id` IS NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO `user_exercise_pref` (`user_id`, `exercise_id`, `hidden`)
SELECT (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1), `id`, 1 FROM `exercise` WHERE `archived` = 1;
--> statement-breakpoint
UPDATE `exercise` SET `archived` = 0 WHERE `archived` = 1;
--> statement-breakpoint
INSERT OR IGNORE INTO `user_setting` (`user_id`, `key`, `value`)
SELECT (SELECT `id` FROM `users` WHERE `role` = 'owner' ORDER BY `created_at` LIMIT 1), `key`, `value` FROM `app_setting` WHERE `key` IN ('gym', 'coach', 'garmin.sync');
--> statement-breakpoint
DELETE FROM `app_setting` WHERE `key` IN ('gym', 'coach', 'garmin.sync');
--> statement-breakpoint
CREATE INDEX `auth_session_user_idx` ON `auth_session` (`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `fit_file_user_sha256_unique` ON `fit_file` (`user_id`,`sha256`);
--> statement-breakpoint
CREATE UNIQUE INDEX `health_metric_key` ON `health_metric` (`user_id`,`date`,`kind`,`source`);
--> statement-breakpoint
CREATE INDEX `exercise_owner_idx` ON `exercise` (`owner_user_id`);
--> statement-breakpoint
CREATE INDEX `ai_call_user_created_idx` ON `ai_call` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `coach_conversation_user_idx` ON `coach_conversation` (`user_id`,`updated_at`);
--> statement-breakpoint
CREATE INDEX `coach_draft_user_idx` ON `coach_draft` (`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX `coach_review_user_idx` ON `coach_review` (`user_id`,`week_start`);
--> statement-breakpoint
CREATE INDEX `pain_flag_user_idx` ON `pain_flag` (`user_id`,`cleared_at`);
--> statement-breakpoint
CREATE INDEX `personal_record_user_idx` ON `personal_record` (`user_id`,`exercise_id`);
--> statement-breakpoint
CREATE INDEX `session_user_started_idx` ON `session` (`user_id`,`started_at`);
--> statement-breakpoint
CREATE INDEX `set_log_user_exercise_idx` ON `set_log` (`user_id`,`exercise_id`,`completed_at`);
--> statement-breakpoint
CREATE INDEX `programme_user_idx` ON `programme` (`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX `routine_user_idx` ON `routine` (`user_id`);
--> statement-breakpoint
CREATE INDEX `push_subscription_user_idx` ON `push_subscription` (`user_id`);
--> statement-breakpoint
CREATE INDEX `rest_timer_user_idx` ON `rest_timer` (`user_id`);
--> statement-breakpoint
CREATE INDEX `run_plan_user_idx` ON `run_plan` (`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX `run_user_started_idx` ON `run` (`user_id`,`started_at`);
