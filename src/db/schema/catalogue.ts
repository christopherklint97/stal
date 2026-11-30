// Exercise library: seeded from free-exercise-db (Unlicense, see vendor/free-exercise-db/NOTICE.md)
// plus the owner's custom exercises.
import { index, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { bool, createdAt, json, updatedAt } from "./helpers.ts";
import { users } from "./users.ts";

export const exercises = sqliteTable(
	"exercise",
	{
		/** Seeded: the dataset id (e.g. "Barbell_Squat"). Custom: "custom-<uuid>". */
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		/** Swedish name, where the curated seed has one (src/server/stal-exercises.ts). */
		nameSv: text("name_sv"),
		/** strength | powerlifting | olympic weightlifting | strongman | plyometrics | stretching | cardio */
		category: text("category").notNull().default("strength"),
		/** Dataset equipment label (barbell, dumbbell, cable, machine, body only, ...). */
		equipment: text("equipment"),
		/** How load is entered and rounded: barbell | dumbbell | machine | cable | bodyweight | band | other. */
		loadType: text("load_type").notNull().default("other"),
		mechanic: text("mechanic"), // compound | isolation
		force: text("force"), // push | pull | static
		level: text("level"),
		instructions: json<string[]>("instructions").notNull().default([]),
		instructionsSv: json<string[]>("instructions_sv"),
		source: text("source").notNull().default("custom"), // free-exercise-db | stal | custom
		sourceRef: text("source_ref"),
		licence: text("licence"),
		/** Custom exercises: the user who made it (only they see it). Null = the shared library. */
		ownerUserId: text("owner_user_id").references(() => users.id, {
			onDelete: "cascade",
		}),
		/** Removed from the shared library for everyone (admin); users hide per user instead. */
		archived: bool("archived").notNull().default(false),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		index("exercise_name_idx").on(t.name),
		index("exercise_owner_idx").on(t.ownerUserId),
	],
);

/** Muscles hit by an exercise. `muscle` is one of MUSCLES in src/engine/muscles.ts. */
export const exerciseMuscles = sqliteTable(
	"exercise_muscle",
	{
		exerciseId: text("exercise_id")
			.notNull()
			.references(() => exercises.id, { onDelete: "cascade" }),
		muscle: text("muscle").notNull(),
		role: text("role").notNull(), // primary | secondary
	},
	(t) => [
		primaryKey({ columns: [t.exerciseId, t.muscle, t.role] }),
		index("exercise_muscle_muscle_idx").on(t.muscle),
	],
);
