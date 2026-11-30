// Loads the vendored free-exercise-db dataset (Unlicense, vendor/free-exercise-db/NOTICE.md)
// into the exercise library on start. Idempotent: re-running updates names, muscles and instructions of
// seeded rows, keeps their ids (history stays linked) and never touches custom exercises (any
// user's), the archived flag or anyone's hidden exercises. The library is shared by all users.
import { eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { DB } from "#/db/index.ts";
import { appSettings, exerciseMuscles, exercises } from "#/db/schema/index.ts";
import { isMuscle } from "#/engine/muscles.ts";
import { loadTypeOf } from "#/engine/settings.ts";

export const DATASET = "free-exercise-db";
export const DATASET_REF = "f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5";

export type DatasetExercise = {
	id: string;
	name: string;
	force: string | null;
	level: string | null;
	mechanic: string | null;
	equipment: string | null;
	primaryMuscles: string[];
	secondaryMuscles: string[];
	instructions: string[];
	category: string;
};

export function seedExercises(
	db: DB,
	list: readonly DatasetExercise[],
): number {
	const now = Date.now();
	// A dataset id that somehow names a custom exercise is skipped, never overwritten.
	const custom = new Set(
		db
			.select({ id: exercises.id })
			.from(exercises)
			.where(
				or(isNotNull(exercises.ownerUserId), eq(exercises.source, "custom")),
			)
			.all()
			.map((r) => r.id),
	);
	const seeded = list.filter((e) => !custom.has(e.id));
	db.transaction((tx) => {
		for (const e of seeded) {
			const row = {
				name: e.name,
				category: e.category,
				equipment: e.equipment,
				loadType: loadTypeOf(e.equipment, e.category),
				mechanic: e.mechanic,
				force: e.force,
				level: e.level,
				instructions: e.instructions,
				source: DATASET,
				sourceRef: DATASET_REF,
				licence: "Unlicense",
				updatedAt: now,
			};
			tx.insert(exercises)
				.values({ id: e.id, ...row, createdAt: now })
				.onConflictDoUpdate({
					target: exercises.id,
					set: row,
					setWhere: isNull(exercises.ownerUserId),
				})
				.run();
		}
		const ids = seeded.map((e) => e.id);
		for (let i = 0; i < ids.length; i += 500)
			tx.delete(exerciseMuscles)
				.where(inArray(exerciseMuscles.exerciseId, ids.slice(i, i + 500)))
				.run();
		const muscles = seeded.flatMap((e) => {
			const primary = e.primaryMuscles.filter(isMuscle);
			const secondary = e.secondaryMuscles.filter(
				(m) => isMuscle(m) && !primary.includes(m),
			);
			return [
				...primary.map((muscle) => ({
					exerciseId: e.id,
					muscle,
					role: "primary",
				})),
				...secondary.map((muscle) => ({
					exerciseId: e.id,
					muscle,
					role: "secondary",
				})),
			];
		});
		for (let i = 0; i < muscles.length; i += 300)
			tx.insert(exerciseMuscles)
				.values(muscles.slice(i, i + 300))
				.onConflictDoNothing()
				.run();
	});
	return list.length;
}

/** The vendored file, relative to the app root (the repo in development, /app in the image). */
export const DATASET_PATH = "vendor/free-exercise-db/exercises.json";

export async function loadDataset(): Promise<DatasetExercise[]> {
	return (await Bun.file(
		`${process.cwd()}/${DATASET_PATH}`,
	).json()) as DatasetExercise[];
}

const SEEDED_KEY = "exercise_dataset";

/** Seed on start when the library is missing or from another dataset version. */
export async function ensureExercises(db: DB): Promise<void> {
	const row = db
		.select()
		.from(appSettings)
		.where(eq(appSettings.key, SEEDED_KEY))
		.get();
	if (row?.value === DATASET_REF) return;
	const n = seedExercises(db, await loadDataset());
	db.insert(appSettings)
		.values({ key: SEEDED_KEY, value: DATASET_REF })
		.onConflictDoUpdate({
			target: appSettings.key,
			set: { value: DATASET_REF },
		})
		.run();
	console.info(`[seed] ${n} exercises from ${DATASET}`);
}
