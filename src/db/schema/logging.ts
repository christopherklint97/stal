// Workouts as logged. Ids are generated on the phone (UUIDv7) so offline writes are idempotent;
// `updatedAt` is the phone's clock and decides last-writer-wins on sync; deletes are soft so a
// late upsert can't resurrect a deleted row.
import {
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { exercises } from "./catalogue.ts";
import { bool, createdAt, json, ms } from "./helpers.ts";
import { programmes, routines } from "./planning.ts";
import { userId } from "./users.ts";

export const sessions = sqliteTable(
	"session",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** The routine or planned session it was started from (planned-vs-actual). */
		routineId: text("routine_id").references(() => routines.id, {
			onDelete: "set null",
		}),
		programmeId: text("programme_id").references(() => programmes.id, {
			onDelete: "set null",
		}),
		title: text("title").notNull(),
		/** strength (Phase 3 adds run and mobility sessions). */
		kind: text("kind").notNull().default("strength"),
		/** manual (logged in the app); later imports add e.g. garmin. */
		source: text("source").notNull().default("manual"),
		startedAt: ms("started_at").notNull(),
		endedAt: ms("ended_at"),
		tz: text("tz").notNull().default("UTC"),
		notes: text("notes").notNull().default(""),
		/** Session RPE (CR-10), optional. */
		sessionRpe: real("session_rpe"),
		/**
		 * Pre-workout readiness check-in, 1–5 each (src/engine/readiness.ts): sleep quality
		 * (5 = great), soreness (5 = very sore), stress (5 = very stressed). Null = skipped.
		 */
		readinessSleep: integer("readiness_sleep"),
		readinessSoreness: integer("readiness_soreness"),
		readinessStress: integer("readiness_stress"),
		/** Health & energy: the week-queue item it was started from, `<week start>:<item id>`. */
		planItem: text("plan_item"),
		/** End-of-session check-in per volume group: soreness going in and pump, 0–3 each. */
		muscleFeedback:
			json<Record<string, { soreness?: number; pump?: number }>>(
				"muscle_feedback",
			),
		updatedAt: ms("updated_at").notNull(),
		deletedAt: ms("deleted_at"),
		/**
		 * Deleted by the app, not by hand: an old workout nobody had begun (src/lib/workout.ts
		 * letGo). Something logged in it on another device brings it back (src/server/sync.ts).
		 */
		autoDiscarded: bool("auto_discarded"),
		createdAt: createdAt(),
	},
	(t) => [
		index("session_started_idx").on(t.startedAt),
		index("session_user_started_idx").on(t.userId, t.startedAt),
	],
);

export const sessionExercises = sqliteTable(
	"session_exercise",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		sessionId: text("session_id")
			.notNull()
			.references(() => sessions.id, { onDelete: "cascade" }),
		exerciseId: text("exercise_id")
			.notNull()
			.references(() => exercises.id),
		position: integer("position").notNull(),
		supersetGroup: text("superset_group"),
		restSeconds: integer("rest_seconds").notNull().default(120),
		notes: text("notes").notNull().default(""),
		/** Set when the exercise was swapped mid-session: what the plan had. */
		replacedExerciseId: text("replaced_exercise_id"),
		/** The prescription it was started with (planned side of planned-vs-actual). */
		targetSets: integer("target_sets"),
		targetRepMin: integer("target_rep_min"),
		targetRepMax: integer("target_rep_max"),
		targetRir: real("target_rir"),
		targetLoadKg: real("target_load_kg"),
		/** How the engine progressed it: ramp | lp | rpe | double | deload | calibrate. */
		progression: text("progression"),
		/** Short reason shown with the prescription, e.g. "+2.5 kg: hit 3×8 at RIR 2". */
		targetReason: text("target_reason"),
		/** Health & energy: the ladder slot (`pattern@level`, "mobility" or "balance"). */
		slot: text("slot"),
		/** Health & energy effort chip: easy | good | hard | couldnt_finish (one per exercise). */
		effort: text("effort"),
		/**
		 * Warm-ups follow the first working weight (src/lib/workout.ts refreshWarmups): set when
		 * the plan flags the lift or warm-ups are added from the sheet, cleared when a warm-up set
		 * is deleted by hand. Null on rows from before it existed.
		 */
		warmup: bool("warmup"),
		updatedAt: ms("updated_at").notNull(),
		deletedAt: ms("deleted_at"),
	},
	(t) => [index("session_exercise_session_idx").on(t.sessionId)],
);

export const setLogs = sqliteTable(
	"set_log",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		sessionId: text("session_id")
			.notNull()
			.references(() => sessions.id, { onDelete: "cascade" }),
		sessionExerciseId: text("session_exercise_id")
			.notNull()
			.references(() => sessionExercises.id, { onDelete: "cascade" }),
		exerciseId: text("exercise_id")
			.notNull()
			.references(() => exercises.id),
		position: integer("position").notNull(),
		/** warmup | working | drop | amrap | failure */
		setType: text("set_type").notNull().default("working"),
		weightKg: real("weight_kg"),
		reps: integer("reps"),
		rpe: real("rpe"),
		rir: real("rir"),
		/** Null until the set is done. */
		completedAt: ms("completed_at"),
		notes: text("notes").notNull().default(""),
		targetReps: integer("target_reps"),
		targetWeightKg: real("target_weight_kg"),
		targetRir: real("target_rir"),
		/** Band used (her own label, e.g. "medium"), for band exercises. */
		band: text("band"),
		/** Seconds held or carried, for timed exercises. */
		seconds: integer("seconds"),
		targetSeconds: integer("target_seconds"),
		/**
		 * Where the ghost weight came from: engine | last | previous | lightest |
		 * estimate:<exercise id> (src/lib/workout.ts). Null for none, older rows and Health & energy.
		 */
		targetSource: text("target_source"),
		/** Derived on write (src/engine/e1rm.ts). */
		e1rmKg: real("e1rm_kg"),
		updatedAt: ms("updated_at").notNull(),
		deletedAt: ms("deleted_at"),
	},
	(t) => [
		index("set_log_session_idx").on(t.sessionId),
		index("set_log_exercise_idx").on(t.exerciseId, t.completedAt),
		index("set_log_user_exercise_idx").on(
			t.userId,
			t.exerciseId,
			t.completedAt,
		),
	],
);

/** PR events, rebuilt per exercise from its sets whenever they change (src/server/records.ts). */
export const personalRecords = sqliteTable(
	"personal_record",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		exerciseId: text("exercise_id")
			.notNull()
			.references(() => exercises.id, { onDelete: "cascade" }),
		/** e1rm | weight | reps (best weight for exactly `reps`) | volume (weight x reps) */
		kind: text("kind").notNull(),
		reps: integer("reps"),
		value: real("value").notNull(),
		previousValue: real("previous_value"),
		weightKg: real("weight_kg").notNull(),
		setLogId: text("set_log_id")
			.notNull()
			.references(() => setLogs.id, { onDelete: "cascade" }),
		sessionId: text("session_id").notNull(),
		achievedAt: integer("achieved_at").notNull(),
	},
	(t) => [
		index("personal_record_exercise_idx").on(t.exerciseId, t.kind),
		index("personal_record_user_idx").on(t.userId, t.exerciseId),
	],
);

/**
 * What the rules engine decided when a session finished (src/server/adapt.ts): next time's load
 * and reps per exercise with the reason, plus the deload, plateau, readiness and ramp-in checks.
 * Written once per finished session, for the "How your plan adapts" screens. It is a record of
 * the decision only: the engine never reads it back.
 */
export const engineDecisions = sqliteTable(
	"engine_decision",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		sessionId: text("session_id")
			.notNull()
			.references(() => sessions.id, { onDelete: "cascade" }),
		/** The session's end time. */
		finishedAt: ms("finished_at").notNull(),
		/** { exercises[], checks } (src/server/adapt.ts, `EngineDecision`). */
		decision: json<Record<string, unknown>>("decision").notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("engine_decision_session_idx").on(t.sessionId),
		index("engine_decision_user_finished_idx").on(t.userId, t.finishedAt),
	],
);
