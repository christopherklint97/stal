CREATE TABLE `engine_decision` (
	`user_id` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`finished_at` integer NOT NULL,
	`decision` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `engine_decision_session_idx` ON `engine_decision` (`session_id`);--> statement-breakpoint
CREATE INDEX `engine_decision_user_finished_idx` ON `engine_decision` (`user_id`,`finished_at`);