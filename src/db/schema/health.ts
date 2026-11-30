// The goal profile and the Health & energy plan (research 05 §6.0): onboarding answers, the
// daily check-in, logged activities and the week's queue. All per user.
import {
	index,
	integer,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { HealthProfile } from "#/engine/health/profile.ts";
import type { QueueItem, Targets } from "#/engine/health/week.ts";
import { createdAt, json, ms, updatedAt } from "./helpers.ts";
import { userId, users } from "./users.ts";

/**
 * Goal and onboarding answers. No row = the strength-first profile from before goals existed.
 * Health answers are minimal flags with a timestamp (§5.3); free text is never stored here.
 */
export const userProfiles = sqliteTable("user_profile", {
	userId: text("user_id")
		.primaryKey()
		.references(() => users.id, { onDelete: "cascade" }),
	/** strength | health */
	goal: text("goal").notNull().default("strength"),
	/** Health & energy answers; null for the strength profile. */
	health: json<HealthProfile>("health"),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

/** Daily energy, mood and sleep, 1–5 each (§4.3); one per local day. */
export const dailyCheckins = sqliteTable(
	"daily_checkin",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** Her local day, YYYY-MM-DD. */
		date: text("date").notNull(),
		energy: integer("energy").notNull(),
		mood: integer("mood").notNull(),
		sleep: integer("sleep").notNull(),
		/** none | above_neck | below_neck_or_fever */
		ill: text("ill").notNull().default("none"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [uniqueIndex("daily_checkin_user_date_idx").on(t.userId, t.date)],
);

/**
 * Walks, rides, swims and other movement logged by hand (§2.3 activity kinds). Runs stay in
 * `run`; both count toward the week's movement minutes.
 */
export const activities = sqliteTable(
	"activity",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** brisk_walk | easy_run | walk_run | cycling | swimming | dancing | hiking | stairs | other */
		kind: text("kind").notNull(),
		startedAt: ms("started_at").notNull(),
		/** Her local day, YYYY-MM-DD. */
		date: text("date").notNull(),
		minutes: integer("minutes").notNull(),
		/** easy | moderate | vigorous */
		intensity: text("intensity").notNull(),
		source: text("source").notNull().default("manual"),
		/** The week-queue item it was logged for, `<week start>:<item id>`. */
		planItem: text("plan_item"),
		createdAt: createdAt(),
	},
	(t) => [index("activity_user_started_idx").on(t.userId, t.startedAt)],
);

/**
 * The week's targets and queue as generated on its first day (§6.2), so next week can ramp
 * from what was planned. Status and the reshuffle are worked out on read; `queue[].status` only
 * records a skip.
 */
export const planWeeks = sqliteTable(
	"plan_week",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** Monday, YYYY-MM-DD. */
		weekStart: text("week_start").notNull(),
		targets: json<Targets>("targets").notNull(),
		queue: json<QueueItem[]>("queue").notNull(),
		reasons: json<string[]>("reasons").notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [uniqueIndex("plan_week_user_week_idx").on(t.userId, t.weekStart)],
);
