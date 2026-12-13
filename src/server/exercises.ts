import { and, asc, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	exerciseMuscles,
	exercises,
	personalRecords,
	sessionExercises,
	sessions,
	setLogs,
	userExercisePrefs,
	userProfiles,
} from "#/db/schema/index.ts";
import { MUSCLES } from "#/engine/muscles.ts";
import { kgLoadType, type LoadType } from "#/engine/settings.ts";
import { isTimed, isTimedSet } from "#/engine/timed.ts";
import { currentLocale } from "#/i18n/locale.ts";
import type { ExerciseDetail, ExerciseSummary } from "#/lib/api-types.ts";
import { exerciseImages } from "#/lib/exercise-images.ts";
import type { SetType } from "#/lib/sync-ops.ts";
import { mine, mineAnd, uid } from "./context.ts";
import { HttpError } from "./http.ts";

/** What the current user can see: the shared library and their own custom exercises. */
export function visibleExercise(): SQL {
	return or(
		isNull(exercises.ownerUserId),
		eq(exercises.ownerUserId, uid()),
	) as SQL;
}

/** Exercises the current user has hidden from their library. */
function hiddenIds(): Set<string> {
	return new Set(
		db
			.select({ id: userExercisePrefs.exerciseId })
			.from(userExercisePrefs)
			.where(mineAnd(userExercisePrefs, eq(userExercisePrefs.hidden, true)))
			.all()
			.map((r) => r.id),
	);
}

/** The exercise's name in the signed-in user's language (Swedish where the seed has one). */
export const localName = (e: { name: string; nameSv: string | null }) =>
	(currentLocale() === "sv" && e.nameSv) || e.name;

/**
 * Band and bodyweight load entry belongs to the Health & energy plan, or to anyone with bands
 * set up; everyone else keeps kg × reps on the library's reclassified entries.
 */
function bandLoads(): boolean {
	const row = db
		.select({ goal: userProfiles.goal, health: userProfiles.health })
		.from(userProfiles)
		.where(mine(userProfiles))
		.get();
	return (
		row?.goal === "health" || (row?.health?.equipment.bands.length ?? 0) > 0
	);
}

/**
 * The library (or just `ids`) as the current user sees it, with muscles. `archived` means
 * hidden for this user (or removed from the shared library).
 */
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
	const hidden = hiddenIds();
	const bands = bandLoads();
	return db
		.select()
		.from(exercises)
		.where(and(visibleExercise(), ids ? inArray(exercises.id, ids) : undefined))
		.orderBy(asc(exercises.name))
		.all()
		.map((e) => ({
			id: e.id,
			name: localName(e),
			category: e.category,
			equipment: e.equipment,
			// Custom exercises keep the load type their owner chose.
			loadType:
				bands || e.source === "custom"
					? (e.loadType as LoadType)
					: kgLoadType(e.loadType as LoadType, e.equipment),
			mechanic: e.mechanic,
			timed: isTimed(e),
			primary: muscles.get(e.id)?.primary ?? [],
			secondary: muscles.get(e.id)?.secondary ?? [],
			custom: e.source === "custom",
			archived: Boolean(e.archived) || hidden.has(e.id),
		}));
}

/** How each exercise's load is entered for the current user (listExercises), by id. */
export function loadTypesOf(ids: readonly string[]): Map<string, LoadType> {
	if (ids.length === 0) return new Map();
	return new Map(
		listExercises([...new Set(ids)]).map((e) => [e.id, e.loadType]),
	);
}

const LOAD_TYPES = [
	"barbell",
	"dumbbell",
	"machine",
	"cable",
	"bodyweight",
	"band",
	"other",
] as const;
const EQUIPMENT: Record<(typeof LOAD_TYPES)[number], string> = {
	barbell: "barbell",
	dumbbell: "dumbbell",
	machine: "machine",
	cable: "cable",
	bodyweight: "body only",
	band: "bands",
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
	if (
		existing &&
		(existing.ownerUserId == null || existing.source !== "custom")
	)
		throw new HttpError(400, "not a custom exercise");
	// Another user's custom exercise looks like any id that can't be used.
	if (existing && existing.ownerUserId !== uid())
		throw new HttpError(404, "not found");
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
			.values({ id, ownerUserId: uid(), ...row })
			.onConflictDoUpdate({
				target: exercises.id,
				set: row,
				setWhere: eq(exercises.ownerUserId, uid()),
			})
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

/** Hide or show an exercise in the current user's library (shared or their own). */
export function setArchived(id: string, archived: boolean): void {
	const visible = db
		.select({ id: exercises.id })
		.from(exercises)
		.where(and(eq(exercises.id, id), visibleExercise()))
		.get();
	if (!visible) throw new HttpError(404, "not found");
	db.insert(userExercisePrefs)
		.values({ userId: uid(), exerciseId: id, hidden: archived })
		.onConflictDoUpdate({
			target: [userExercisePrefs.userId, userExercisePrefs.exerciseId],
			set: { hidden: archived },
		})
		.run();
}

export function exerciseDetail(id: string): ExerciseDetail {
	const e = db
		.select()
		.from(exercises)
		.where(and(eq(exercises.id, id), visibleExercise()))
		.get();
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
			seconds: setLogs.seconds,
			targetSeconds: setLogs.targetSeconds,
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
			mineAnd(
				setLogs,
				mine(sessions),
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
				bestSeconds: null,
				sets: [],
			};
			bySession.set(r.sessionId, s);
		}
		// Holds and carries: seconds only, no effort, kg, e1RM or volume.
		const timed = isTimedSet(r, summary);
		s.sets.push({
			setType: r.setType as SetType,
			weightKg: timed ? null : r.weightKg,
			reps: timed ? null : r.reps,
			rpe: timed ? null : r.rpe,
			rir: timed ? null : r.rir,
			e1rmKg: timed ? null : r.e1rmKg,
			seconds: r.seconds,
		});
		if (r.setType !== "warmup" && timed) {
			if (r.seconds != null && r.seconds > 0)
				s.bestSeconds = Math.max(s.bestSeconds ?? 0, r.seconds);
		} else if (r.setType !== "warmup") {
			if (r.e1rmKg != null) s.bestE1rm = Math.max(s.bestE1rm ?? 0, r.e1rmKg);
			if (r.weightKg != null) s.topKg = Math.max(s.topKg ?? 0, r.weightKg);
			s.volumeKg += (r.weightKg ?? 0) * (r.reps ?? 0);
		}
	}
	const records = db
		.select()
		.from(personalRecords)
		.where(mineAnd(personalRecords, eq(personalRecords.exerciseId, id)))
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
			instructions:
				currentLocale() === "sv" && e.instructionsSv?.length
					? e.instructionsSv
					: e.instructions,
			images: summary.custom ? [] : exerciseImages(id),
			level: e.level,
			source: e.source,
		},
		sessions: [...bySession.values()],
		records,
	};
}
