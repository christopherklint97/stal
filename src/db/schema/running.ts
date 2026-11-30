// Running: logged runs (typed in, FIT uploads, Garmin pulls), the raw FIT files, pain
// check-ins, the run plan, and daily health metrics from the watch. The plan's state is not
// stored: the engine replays it from runs and check-ins (src/engine/run/plan.ts).
import {
	blob,
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { bool, createdAt, json, ms, updatedAt } from "./helpers.ts";
import { userId } from "./users.ts";

export type RunLap = {
	startMs: number;
	seconds: number;
	meters: number | null;
	avgHr: number | null;
	maxHr: number | null;
	avgCadence: number | null;
};

/** Downsampled time series: offsets in seconds from the start, null where not recorded. */
export type RunSeries = {
	t: number[];
	hr: (number | null)[];
	cadence: (number | null)[];
	/** Speed, metres per second. */
	speed: (number | null)[];
	altitude: (number | null)[];
};

export const runs = sqliteTable(
	"run",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** manual | fit | garmin_api */
		source: text("source").notNull(),
		startedAt: ms("started_at").notNull(),
		/** IANA zone of the start, so the run lands on the right local day. */
		tz: text("tz").notNull().default("UTC"),
		title: text("title").notNull().default(""),
		/** The plan slot it fulfilled ("<monday day>:<index>"), set when logged against the plan. */
		plannedKey: text("planned_key"),
		distanceM: real("distance_m"),
		durationS: real("duration_s").notNull(),
		movingS: real("moving_s"),
		avgHr: integer("avg_hr"),
		maxHr: integer("max_hr"),
		/** Steps per minute (both feet). */
		avgCadence: integer("avg_cadence"),
		/** Session RPE 1–10. */
		rpe: integer("rpe"),
		elevationGainM: real("elevation_gain_m"),
		/** Garmin activity id for API pulls. */
		externalId: text("external_id"),
		fitFileId: text("fit_file_id"),
		laps: json<RunLap[]>("laps"),
		series: json<RunSeries>("series"),
		notes: text("notes").notNull().default(""),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
		deletedAt: ms("deleted_at"),
	},
	(t) => [
		index("run_started_idx").on(t.startedAt),
		index("run_external_idx").on(t.externalId),
		index("run_user_started_idx").on(t.userId, t.startedAt),
	],
);

export const fitFiles = sqliteTable(
	"fit_file",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		sha256: text("sha256").notNull(),
		filename: text("filename").notNull(),
		size: integer("size").notNull(),
		/** The original bytes, kept for re-parsing. */
		data: blob("data", { mode: "buffer" }).notNull(),
		/** fit | garmin_api */
		source: text("source").notNull().default("fit"),
		parsedAt: ms("parsed_at"),
		/** Why it didn't become a run (not a running activity, parse error, duplicate). */
		error: text("error"),
		runId: text("run_id"),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex("fit_file_user_sha256_unique").on(t.userId, t.sha256)],
);

export const painCheckins = sqliteTable(
	"pain_checkin",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		runId: text("run_id")
			.notNull()
			.references(() => runs.id, { onDelete: "cascade" }),
		/** after_run | next_morning */
		kind: text("kind").notNull(),
		/** 0–10 */
		score: integer("score").notNull(),
		/** knee | hip | shin | calf_achilles | foot_ankle | other, or null for no pain. */
		area: text("area"),
		limp: bool("limp").notNull().default(false),
		swelling: bool("swelling").notNull().default(false),
		note: text("note").notNull().default(""),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex("pain_checkin_run_kind_idx").on(t.runId, t.kind)],
);

export type RunPlanConfig = {
	/** Ladder step to start at (0 = the first walk-run session). */
	startStep: number;
	/** walk_run | continuous */
	startPhase: "walk_run" | "continuous";
	/** The usual morning knee feeling, 0–10 (02 §8.5 knee_baseline). */
	painBaseline: number;
	/** Max heart rate if known, for easy-run HR targets on the watch. */
	hrMax: number | null;
	/** Lifting weekdays (Mon = 0), for the calendar. */
	liftWeekdays: number[];
	/** Preferred run weekdays (Mon = 0). */
	runWeekdays: number[];
	/** Per planned run ("<monday day>:<index>"): moved day, type, shorter minutes. */
	overrides: Record<string, { day?: number; type?: string; minutes?: number }>;
};

export const runPlans = sqliteTable(
	"run_plan",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** run30 | 5k | 10k | half | marathon */
		goal: text("goal").notNull(),
		/** active | archived */
		status: text("status").notNull().default("active"),
		/** YYYY-MM-DD */
		startDate: text("start_date").notNull(),
		raceDate: text("race_date"),
		config: json<RunPlanConfig>("config").notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index("run_plan_user_idx").on(t.userId, t.status)],
);

export const healthMetrics = sqliteTable(
	"health_metric",
	{
		userId: userId(),
		/** YYYY-MM-DD (the watch's calendar date). */
		date: text("date").notNull(),
		/** resting_hr | hrv | sleep_score | sleep_seconds | body_battery_high | body_battery_low | vo2max */
		kind: text("kind").notNull(),
		value: real("value").notNull(),
		/** garmin_api | fit */
		source: text("source").notNull(),
		updatedAt: updatedAt(),
	},
	(t) => [
		uniqueIndex("health_metric_key").on(t.userId, t.date, t.kind, t.source),
	],
);
