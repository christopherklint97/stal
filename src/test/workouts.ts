// Test helper: a workout with its sets straight into the database, as the current user.
import { randomUUID } from "node:crypto";
import { db } from "#/db/index.ts";
import { sessionExercises, sessions, setLogs } from "#/db/schema/index.ts";
import { e1rmOfSet } from "#/engine/e1rm.ts";
import { uid } from "#/server/context.ts";
import { rebuildRecords } from "#/server/records.ts";

export type TestSet = {
	kg?: number | null;
	reps?: number | null;
	rir?: number | null;
	seconds?: number | null;
	type?: "warmup" | "working";
	/** False: planned but not done. */
	done?: boolean;
	deleted?: boolean;
};

export type TestWorkout = {
	at: number;
	minutes?: number;
	/** Minutes the sets are spread over, when it was left open after the last one. */
	setMinutes?: number;
	title?: string;
	tz?: string;
	routineId?: string | null;
	programmeId?: string | null;
	planItem?: string | null;
	finished?: boolean;
	deleted?: boolean;
	exercises?: { id: string; sets: TestSet[]; deleted?: boolean }[];
};

/** Insert workouts in one go; records are rebuilt once at the end. Returns the session ids. */
export function addWorkouts(list: readonly TestWorkout[]): string[] {
	const userId = uid();
	const touched = new Set<string>();
	const ids = db.transaction((tx) =>
		list.map((w) => {
			const id = randomUUID();
			tx.insert(sessions)
				.values({
					id,
					userId,
					routineId: w.routineId ?? null,
					programmeId: w.programmeId ?? null,
					planItem: w.planItem ?? null,
					title: w.title ?? "Workout",
					startedAt: w.at,
					endedAt:
						w.finished === false ? null : w.at + (w.minutes ?? 45) * 60_000,
					tz: w.tz ?? "Europe/Stockholm",
					updatedAt: w.at,
					createdAt: w.at,
					deletedAt: w.deleted ? w.at : null,
				})
				.run();
			const total = w.exercises?.reduce((n, e) => n + e.sets.length, 0) ?? 0;
			const setMs = ((w.setMinutes ?? w.minutes ?? 45) * 60_000) / total;
			let nth = 0;
			w.exercises?.forEach((e, position) => {
				touched.add(e.id);
				const entry = randomUUID();
				tx.insert(sessionExercises)
					.values({
						id: entry,
						userId,
						sessionId: id,
						exerciseId: e.id,
						position,
						updatedAt: w.at,
						deletedAt: e.deleted ? w.at : null,
					})
					.run();
				const rows = e.sets.map((s, i) => {
					const set = {
						weightKg: s.kg ?? null,
						reps: s.reps ?? null,
						rir: s.rir ?? null,
						seconds: s.seconds ?? null,
					};
					nth++;
					const doneAt = w.at + Math.round(nth * setMs);
					return {
						id: randomUUID(),
						userId,
						sessionId: id,
						sessionExerciseId: entry,
						exerciseId: e.id,
						position: i,
						setType: s.type ?? "working",
						...set,
						e1rmKg: e1rmOfSet(set),
						completedAt: s.done === false ? null : doneAt,
						updatedAt: w.at,
						deletedAt: s.deleted ? w.at : null,
					};
				});
				if (rows.length) tx.insert(setLogs).values(rows).run();
			});
			return id;
		}),
	);
	for (const e of touched) rebuildRecords(e);
	return ids;
}
