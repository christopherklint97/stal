import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	exerciseMuscles,
	exercises,
	personalRecords,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { MUSCLES } from "#/engine/muscles.ts";
import type { LoadType } from "#/engine/settings.ts";
import type { ExerciseDetail, ExerciseSummary } from "#/lib/api-types.ts";
import type { SetType } from "#/lib/sync-ops.ts";
import { HttpError } from "./http.ts";

/** The library (or just `ids`), with muscles. */
export function listExercises(ids?: string[]): ExerciseSummary[] {
	const muscles = new Map<string, { primary: string[]; secondary: string[] }>();
	const muscleRows = ids
		? db
				.select()
				.from(exerciseMuscles)
				.where(inArray(exerciseMuscles.exerciseId, ids))
				.all()
		: db.select().from(exerciseMuscles).all();
	for (const m of muscleRows) {
		const e = muscles.get(m.exerciseId) ?? { primary: [], secondary: [] };
		(m.role === "primary" ? e.primary : e.secondary).push(m.muscle);
		muscles.set(m.exerciseId, e);
	}
	return db
		.select()
		.from(exercises)
		.where(ids ? inArray(exercises.id, ids) : undefined)
		.orderBy(asc(exercises.name))
		.all()
		.map((e) => ({
			id: e.id,
			name: e.name,
			category: e.category,
			equipment: e.equipment,
			loadType: e.loadType as LoadType,
			mechanic: e.mechanic,
			primary: muscles.get(e.id)?.primary ?? [],
			secondary: muscles.get(e.id)?.secondary ?? [],
			custom: e.source === "custom",
			archived: Boolean(e.archived),
		}));
}

const LOAD_TYPES = [
	"barbell",
	"dumbbell",
	"machine",
	"cable",
	"bodyweight",
	"other",
] as const;
const EQUIPMENT: Record<(typeof LOAD_TYPES)[number], string> = {
	barbell: "barbell",
	dumbbell: "dumbbell",
	machine: "machine",
	cable: "cable",
	bodyweight: "body only",
	other: "other",
};

export const customExerciseInput = z.object({
	id: z.string().startsWith("custom-").max(64).optional(),
	name: z.string().trim().min(1).max(80),
	loadType: z.enum(LOAD_TYPES),
	mechanic: z.enum(["compound", "isolation"]).nullable().default(null),
	primary: z.array(z.enum(MUSCLES)).min(1).max(4),
	secondary: z.array(z.enum(MUSCLES)).max(8).default([]),
});

export function saveCustomExercise(
	input: z.infer<typeof customExerciseInput>,
): string {
	const id = input.id ?? `custom-${crypto.randomUUID()}`;
	const existing = db
		.select()
		.from(exercises)
		.where(eq(exercises.id, id))
		.get();
	if (existing && existing.source !== "custom")
		throw new HttpError(400, "not a custom exercise");
	const row = {
		name: input.name,
		category: "strength",
		equipment: EQUIPMENT[input.loadType],
		loadType: input.loadType,
		mechanic: input.mechanic,
		source: "custom",
		updatedAt: Date.now(),
	};
	db.transaction((tx) => {
		tx.insert(exercises)
			.values({ id, ...row })
			.onConflictDoUpdate({ target: exercises.id, set: row })
			.run();
		tx.delete(exerciseMuscles).where(eq(exerciseMuscles.exerciseId, id)).run();
		const secondary = input.secondary.filter((m) => !input.primary.includes(m));
		tx.insert(exerciseMuscles)
			.values([
				...input.primary.map((muscle) => ({
					exerciseId: id,
					muscle,
					role: "primary",
				})),
				...secondary.map((muscle) => ({
					exerciseId: id,
					muscle,
					role: "secondary",
				})),
			])
			.run();
	});
	return id;
}

export function setArchived(id: string, archived: boolean): void {
	const res = db
		.update(exercises)
		.set({ archived, updatedAt: Date.now() })
		.where(eq(exercises.id, id))
		.returning({ id: exercises.id })
		.all();
	if (res.length === 0) throw new HttpError(404, "not found");
}

export function exerciseDetail(id: string): ExerciseDetail {
	const e = db.select().from(exercises).where(eq(exercises.id, id)).get();
	if (!e) throw new HttpError(404, "not found");
	const summary = listExercises([id])[0];
	const rows = db
		.select({
			sessionId: sessions.id,
			startedAt: sessions.startedAt,
			title: sessions.title,
			setType: setLogs.setType,
			weightKg: setLogs.weightKg,
			reps: setLogs.reps,
			rpe: setLogs.rpe,
			rir: setLogs.rir,
			e1rmKg: setLogs.e1rmKg,
			completedAt: setLogs.completedAt,
		})
		.from(setLogs)
		.innerJoin(
			sessionExercises,
			eq(sessionExercises.id, setLogs.sessionExerciseId),
		)
		.innerJoin(sessions, eq(sessions.id, setLogs.sessionId))
		.where(
			and(
				eq(setLogs.exerciseId, id),
				isNull(setLogs.deletedAt),
				isNull(sessionExercises.deletedAt),
				isNull(sessions.deletedAt),
			),
		)
		.orderBy(
			desc(sessions.startedAt),
			asc(sessionExercises.position),
			asc(setLogs.position),
		)
		.all()
		.filter((r) => r.completedAt != null);
	const bySession = new Map<string, ExerciseDetail["sessions"][number]>();
	for (const r of rows) {
		let s = bySession.get(r.sessionId);
		if (!s) {
			s = {
				sessionId: r.sessionId,
				startedAt: r.startedAt,
				title: r.title,
				bestE1rm: null,
				topKg: null,
				volumeKg: 0,
				sets: [],
			};
			bySession.set(r.sessionId, s);
		}
		s.sets.push({
			setType: r.setType as SetType,
			weightKg: r.weightKg,
			reps: r.reps,
			rpe: r.rpe,
			rir: r.rir,
			e1rmKg: r.e1rmKg,
		});
		if (r.setType !== "warmup") {
			if (r.e1rmKg != null) s.bestE1rm = Math.max(s.bestE1rm ?? 0, r.e1rmKg);
			if (r.weightKg != null) s.topKg = Math.max(s.topKg ?? 0, r.weightKg);
			s.volumeKg += (r.weightKg ?? 0) * (r.reps ?? 0);
		}
	}
	const records = db
		.select()
		.from(personalRecords)
		.where(eq(personalRecords.exerciseId, id))
		.orderBy(asc(personalRecords.achievedAt))
		.all()
		.map((r) => ({
			kind: r.kind,
			reps: r.reps,
			value: r.value,
			weightKg: r.weightKg,
			achievedAt: r.achievedAt,
			sessionId: r.sessionId,
		}));
	return {
		exercise: {
			...summary,
			instructions: e.instructions,
			level: e.level,
			source: e.source,
		},
		sessions: [...bySession.values()],
		records,
	};
}
