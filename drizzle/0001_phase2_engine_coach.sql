CREATE TABLE `ai_call` (
	`id` text PRIMARY KEY NOT NULL,
	`task` text NOT NULL,
	`model` text NOT NULL,
	`prompt_tokens` integer,
	`cached_tokens` integer,
	`completion_tokens` integer,
	`cost_usd` real,
	`duration_ms` integer,
	`ok` integer NOT NULL,
	`error` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_call_created_idx` ON `ai_call` (`created_at`);--> statement-breakpoint
CREATE TABLE `coach_conversation` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE TABLE `coach_draft` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text,
	`source` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`rationale` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`validation` text NOT NULL,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`conversation_id`) REFERENCES `coach_conversation`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `coach_draft_status_idx` ON `coach_draft` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `coach_message` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`tool_calls` text,
	`tool_call_id` text,
	`tool_name` text,
	`tool_result` text,
	`kind` text DEFAULT 'chat' NOT NULL,
	`ungrounded` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `coach_conversation`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `coach_message_conversation_idx` ON `coach_message` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `coach_review` (
	`id` text PRIMARY KEY NOT NULL,
	`week_start` text NOT NULL,
	`facts` text NOT NULL,
	`narrative` text,
	`model` text,
	`trigger` text DEFAULT 'manual' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pain_flag` (
	`id` text PRIMARY KEY NOT NULL,
	`region` text NOT NULL,
	`level` text NOT NULL,
	`rule` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer,
	`cleared_at` integer
);
--> statement-breakpoint
CREATE INDEX `pain_flag_region_idx` ON `pain_flag` (`region`,`cleared_at`);--> statement-breakpoint
ALTER TABLE `session_exercise` ADD `progression` text;--> statement-breakpoint
ALTER TABLE `session_exercise` ADD `target_reason` text;--> statement-breakpoint
ALTER TABLE `session` ADD `readiness_sleep` integer;--> statement-breakpoint
ALTER TABLE `session` ADD `readiness_soreness` integer;--> statement-breakpoint
ALTER TABLE `session` ADD `readiness_stress` integer;--> statement-breakpoint
ALTER TABLE `session` ADD `muscle_feedback` text;