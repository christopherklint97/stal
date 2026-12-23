import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	or,
	type SQL,
} from "drizzle-orm";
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
import { rirOf } from "#/engine/e1rm.ts";
import { MUSCLES } from "#/engine/muscles.ts";
import { REP_PR_MAX } from "#/engine/records.ts";
import { localDay } from "#/engine/run/days.ts";
import {
	addedKg,
	isBodyweightLoad,
	kgLoadType,
	type LoadType,
} from "#/engine/settings.ts";
import { isTimed, isTimedSet } from "#/engine/timed.ts";
import { currentLocale } from "#/i18n/locale.ts";
import type {
	ExerciseDetail,
	ExercisePoint,
	ExerciseSummary,
} from "#/lib/api-types.ts";
import { exerciseImages } from "#/lib/exercise-images.ts";
import type { SetType } from "#/lib/sync-ops.ts";
import { mine, mineAnd, uid } from "./context.ts";
import { HttpError } from "./http.ts";
import { programmeHistory } from "./programme.ts";
import { setCounts } from "./records.ts";
import { userTz } from "./run/runs.ts";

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

/** Workouts sent with the exercise; older ones come a page at a time. */
export const EXERCISE_SESSIONS = 10;

function visible(id: string) {
	const e = db
		.select()
		.from(exercises)
		.where(and(eq(exercises.id, id), visibleExercise()))
		.get();
	if (!e) throw new HttpError(404, "not found");
	return e;
}

type ExerciseSession = ExerciseDetail["sessions"][number];

/** Every finished workout with the exercise, newest first, and its chart points, oldest first. */
function exerciseHistory(summary: ExerciseSummary) {
	const rows = db
		.select({
			sessionId: sessions.id,
			startedAt: sessions.startedAt,
			routineId: sessions.routineId,
			title: sessions.title,
			tz: sessions.tz,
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
		.where(setCounts(summary.id, true))
		.orderBy(
			desc(sessions.startedAt),
			asc(sessionExercises.position),
			asc(setLogs.position),
		)
		.all();
	const tz = userTz();
	const plan = programmeHistory(tz);
	const bodyweight = isBodyweightLoad(summary);
	const list = new Map<string, ExerciseSession>();
	const points = new Map<string, ExercisePoint>();
	const reps = new Map<
		number,
		NonNullable<ExerciseDetail["repBests"]>[number]
	>();
	for (const r of rows) {
		let s = list.get(r.sessionId);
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
			list.set(r.sessionId, s);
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
		if (r.setType === "warmup") continue;
		let p = points.get(r.sessionId);
		if (!p) {
			const phase = plan.planOf(r)?.phase;
			p = {
				sessionId: r.sessionId,
				at: r.startedAt,
				day: localDay(r.startedAt, r.tz || tz),
				sets: 0,
				e1rm: null,
				rated: false,
				topKg: null,
				topReps: null,
				volumeKg: 0,
				reps: [],
				seconds: null,
				light: phase != null && phase !== "build",
			};
			points.set(r.sessionId, p);
		}
		p.sets++;
		if (timed) {
			if (r.seconds != null && r.seconds > 0)
				p.seconds = Math.max(p.seconds ?? 0, r.seconds);
			continue;
		}
		if (r.e1rmKg != null) {
			p.e1rm = Math.max(p.e1rm ?? 0, r.e1rmKg);
			p.rated ||= rirOf(r) != null;
		}
		const kg = bodyweight ? (addedKg(r.weightKg) ?? 0) : r.weightKg;
		if (kg != null) {
			if (p.topKg == null || kg > p.topKg) p.topReps = null;
			p.topKg = Math.max(p.topKg ?? 0, kg);
			if (kg === p.topKg && r.reps != null)
				p.topReps = Math.max(p.topReps ?? 0, r.reps);
		}
		if (r.reps != null && r.reps >= 1) {
			const same = p.reps.find((x) => x.kg === (kg ?? 0));
			if (same) same.reps = Math.max(same.reps, r.reps);
			else p.reps.push({ kg: kg ?? 0, reps: r.reps });
		}
		p.volumeKg += (r.weightKg ?? 0) * (r.reps ?? 0);
		// Rows run newest first: >= leaves the first time a weight was reached.
		if (
			r.reps != null &&
			r.reps >= 1 &&
			r.reps <= REP_PR_MAX &&
			r.weightKg != null &&
			r.weightKg > 0 &&
			r.weightKg >= (reps.get(r.reps)?.weightKg ?? 0)
		)
			reps.set(r.reps, {
				reps: r.reps,
				weightKg: r.weightKg,
				at: r.startedAt,
				sessionId: r.sessionId,
			});
	}
	for (const [id, s] of list) {
		const p = points.get(id);
		if (!p) continue;
		s.bestE1rm = p.e1rm;
		s.topKg = p.topKg;
		s.volumeKg = p.volumeKg;
		s.bestSeconds = p.seconds;
	}
	return {
		sessions: [...list.values()],
		points: [...points.values()].reverse(),
		repBests: [...reps.values()].sort((a, b) => a.reps - b.reps),
	};
}

/** Older workouts with the exercise, a page at a time (`before` = the last one's start). */
export function exerciseSessionsBefore(
	id: string,
	before: number,
): { sessions: ExerciseSession[]; more: boolean } {
	visible(id);
	const older = exerciseHistory(listExercises([id])[0]).sessions.filter(
		(s) => s.startedAt < before,
	);
	return {
		sessions: older.slice(0, EXERCISE_SESSIONS),
		more: older.length > EXERCISE_SESSIONS,
	};
}

export function exerciseDetail(id: string): ExerciseDetail {
	const e = visible(id);
	const summary = listExercises([id])[0];
	const history = exerciseHistory(summary);
	const records = db
		.select({
			kind: personalRecords.kind,
			reps: personalRecords.reps,
			value: personalRecords.value,
			weightKg: personalRecords.weightKg,
			achievedAt: personalRecords.achievedAt,
			sessionId: personalRecords.sessionId,
		})
		.from(personalRecords)
		.innerJoin(sessions, eq(sessions.id, personalRecords.sessionId))
		.where(
			mineAnd(
				personalRecords,
				mine(sessions),
				eq(personalRecords.exerciseId, id),
				isNotNull(sessions.endedAt),
			),
		)
		.orderBy(desc(personalRecords.value), asc(personalRecords.achievedAt))
		.all();
	// Years of training set hundreds; the page shows the best of three kinds.
	const best = (["e1rm", "weight", "volume"] as const).flatMap(
		(kind) => records.find((r) => r.kind === kind) ?? [],
	);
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
		sessions: history.sessions.slice(0, EXERCISE_SESSIONS),
		more: history.sessions.length > EXERCISE_SESSIONS,
		points: history.points,
		repBests: history.repBests,
		records: best,
	};
}
