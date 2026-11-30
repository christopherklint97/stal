// Programmes, mesocycles and routines. A routine is a reusable template; a planned session is
// a routine that belongs to a programme week (programmeId + week + day set).
import {
	index,
	integer,
	real,
	sqliteTable,
	text,
} from "drizzle-orm/sqlite-core";
import { exercises } from "./catalogue.ts";
import { bool, createdAt, json, ms, updatedAt } from "./helpers.ts";
import { userId } from "./users.ts";

export const programmes = sqliteTable(
	"programme",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		/** comeback (Phase 1 generator); Phase 2 adds engine-built kinds. */
		kind: text("kind").notNull(),
		daysPerWeek: integer("days_per_week").notNull(),
		status: text("status").notNull().default("active"), // active | archived
		/** generator | user | ai_draft (Phase 2: drafts are proposed, then applied by the owner). */
		createdBy: text("created_by").notNull().default("generator"),
		/** YYYY-MM-DD, the Monday-or-whatever day week 1 starts. */
		startDate: text("start_date").notNull(),
		/** Generator inputs (days, ramp length, baselines) so the plan can be rebuilt or explained. */
		config: json<Record<string, unknown>>("config").notNull(),
		/** Rule trace: which rule set which number, with research references. */
		rationale: json<string[]>("rationale").notNull().default([]),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index("programme_user_idx").on(t.userId, t.status)],
);

export const mesocycles = sqliteTable(
	"mesocycle",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		programmeId: text("programme_id")
			.notNull()
			.references(() => programmes.id, { onDelete: "cascade" }),
		idx: integer("idx").notNull(),
		/** ramp_in | build | deload (Phase 2 adds accumulate/test/return_to_run). */
		phase: text("phase").notNull(),
		/** First programme week (1-based) and number of weeks. */
		startWeek: integer("start_week").notNull(),
		weeks: integer("weeks").notNull(),
		/** Per-week volume multipliers, RIR targets and load factors used to build the weeks. */
		rules: json<Record<string, unknown>>("rules").notNull(),
	},
	(t) => [index("mesocycle_programme_idx").on(t.programmeId)],
);

export const routines = sqliteTable(
	"routine",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		notes: text("notes").notNull().default(""),
		programmeId: text("programme_id").references(() => programmes.id, {
			onDelete: "cascade",
		}),
		mesocycleId: text("mesocycle_id").references(() => mesocycles.id, {
			onDelete: "cascade",
		}),
		/** Programme week (1-based) and day within the week (1-based); null for plain routines. */
		week: integer("week"),
		day: integer("day"),
		position: integer("position").notNull().default(0),
		archivedAt: ms("archived_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		index("routine_programme_idx").on(t.programmeId, t.week, t.day),
		index("routine_user_idx").on(t.userId),
	],
);

export const routineExercises = sqliteTable(
	"routine_exercise",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		routineId: text("routine_id")
			.notNull()
			.references(() => routines.id, { onDelete: "cascade" }),
		exerciseId: text("exercise_id")
			.notNull()
			.references(() => exercises.id),
		position: integer("position").notNull(),
		/** Exercises sharing a group letter form a superset (rest after the last one). */
		supersetGroup: text("superset_group"),
		sets: integer("sets").notNull().default(3),
		repMin: integer("rep_min").notNull().default(8),
		repMax: integer("rep_max").notNull().default(12),
		targetRir: real("target_rir"),
		/** Fixed planned load; null = suggested at session start from history/baselines. */
		targetLoadKg: real("target_load_kg"),
		restSeconds: integer("rest_seconds").notNull().default(120),
		/** Offer a warm-up ramp before the first working set. */
		warmup: bool("warmup").notNull().default(false),
		/** main | secondary | accessory (drives warm-ups and default rests). */
		role: text("role").notNull().default("accessory"),
		notes: text("notes").notNull().default(""),
	},
	(t) => [index("routine_exercise_routine_idx").on(t.routineId)],
);
