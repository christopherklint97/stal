// The workout being logged, as pure state transitions. Each returns the new state and the rows
// that changed; the caller writes those to the outbox first (src/lib/app-store.ts).
import { e1rmOfSet, round1 } from "#/engine/e1rm.ts";
import {
	applySet,
	type Bests,
	emptyBests,
	type PrHit,
	type PrSet,
	prsForSet,
} from "#/engine/records.ts";
import type { GymSettings, LoadType } from "#/engine/settings.ts";
import { suggestLoad } from "#/engine/suggest.ts";
import type {
	ActiveSession,
	Bootstrap,
	ExerciseSummary,
	RoutineDto,
	RoutineExerciseDto,
} from "./api-types.ts";
import { uuidv7 } from "./ids.ts";
import type { EntryRow, SessionRow, SetRow, SetType } from "./sync-ops.ts";

export type Change =
	| { kind: "session"; row: SessionRow }
	| { kind: "entry"; row: EntryRow }
	| { kind: "set"; row: SetRow };
export type Step = { state: ActiveSession; changes: Change[] };

export type Ctx = {
	now: number;
	tz: string;
	settings: GymSettings;
	exercises: Map<string, ExerciseSummary>;
	lastPerformance: Bootstrap["lastPerformance"];
	recentE1rms: Bootstrap["recentE1rms"];
	/** Main-lift baseline e1RMs from the programme setup, by exercise id. */
	baselineE1rm: Record<string, number>;
	/** Programme week load factor (deload 0.95). */
	loadMultiplier: number;
};

const loadTypeIn = (ctx: Ctx, exerciseId: string): LoadType =>
	ctx.exercises.get(exerciseId)?.loadType ?? "other";

/** Working sets from last time, for "last: 80 × 8" hints and as a fallback ghost. */
export function lastWorking(
	ctx: Pick<Ctx, "lastPerformance">,
	exerciseId: string,
) {
	return (ctx.lastPerformance[exerciseId]?.sets ?? []).filter(
		(s) => s.setType !== "warmup",
	);
}

type Plan = Pick<
	RoutineExerciseDto,
	"sets" | "repMin" | "repMax" | "targetRir" | "targetLoadKg"
>;

/** Ghost values for the working sets of a planned exercise. */
export function plannedSets(
	ctx: Ctx,
	exerciseId: string,
	plan: Plan,
): { weightKg: number | null; reps: number | null }[] {
	const last = lastWorking(ctx, exerciseId);
	const suggested =
		plan.targetLoadKg ??
		suggestLoad(
			{
				repMax: plan.repMax,
				targetRir: plan.targetRir,
				loadType: loadTypeIn(ctx, exerciseId),
				historyE1rms: ctx.recentE1rms[exerciseId] ?? [],
				lastTopKg: last.reduce<number | null>(
					(m, s) => (s.weightKg == null ? m : Math.max(m ?? 0, s.weightKg)),
					null,
				),
				baselineE1rm: ctx.baselineE1rm[exerciseId] ?? null,
				loadMultiplier: ctx.loadMultiplier,
			},
			ctx.settings,
		).weightKg;
	return Array.from({ length: plan.sets }, (_, i) => {
		const prev = last[Math.min(i, last.length - 1)];
		return {
			weightKg: suggested ?? prev?.weightKg ?? null,
			reps: suggested != null ? plan.repMax : (prev?.reps ?? plan.repMax),
		};
	});
}

function newEntry(
	sessionId: string,
	exerciseId: string,
	position: number,
	plan: Partial<RoutineExerciseDto>,
	now: number,
): EntryRow {
	return {
		id: uuidv7(now),
		sessionId,
		exerciseId,
		position,
		supersetGroup: plan.supersetGroup ?? null,
		restSeconds: plan.restSeconds ?? 120,
		notes: "",
		replacedExerciseId: null,
		targetSets: plan.sets ?? null,
		targetRepMin: plan.repMin ?? null,
		targetRepMax: plan.repMax ?? null,
		targetRir: plan.targetRir ?? null,
		targetLoadKg: plan.targetLoadKg ?? null,
		updatedAt: now,
		deletedAt: null,
	};
}

function newSet(
	entry: EntryRow,
	position: number,
	ghost: { weightKg: number | null; reps: number | null },
	now: number,
	setType: SetType = "working",
): SetRow {
	return {
		id: uuidv7(now),
		sessionId: entry.sessionId,
		sessionExerciseId: entry.id,
		exerciseId: entry.exerciseId,
		position,
		setType,
		weightKg: null,
		reps: null,
		rpe: null,
		rir: null,
		completedAt: null,
		notes: "",
		targetReps: ghost.reps,
		targetWeightKg: ghost.weightKg,
		targetRir: setType === "warmup" ? null : entry.targetRir,
		updatedAt: now,
		deletedAt: null,
	};
}

const DEFAULT_PLAN: Plan = {
	sets: 3,
	repMin: 8,
	repMax: 12,
	targetRir: 2,
	targetLoadKg: null,
};

export function startSession(
	ctx: Ctx,
	from: {
		routine: RoutineDto | null;
		title: string;
		programmeId: string | null;
	},
): Step {
	const session: SessionRow = {
		id: uuidv7(ctx.now),
		routineId: from.routine?.id ?? null,
		programmeId: from.programmeId,
		title: from.title,
		startedAt: ctx.now,
		endedAt: null,
		tz: ctx.tz,
		notes: "",
		sessionRpe: null,
		updatedAt: ctx.now,
		deletedAt: null,
	};
	const entries: EntryRow[] = [];
	const sets: SetRow[] = [];
	for (const [i, re] of (from.routine?.exercises ?? []).entries()) {
		const entry = newEntry(session.id, re.exerciseId, i, re, ctx.now);
		entries.push(entry);
		for (const [j, g] of plannedSets(ctx, re.exerciseId, re).entries())
			sets.push(newSet(entry, j, g, ctx.now));
	}
	return {
		state: { session, entries, sets },
		changes: [
			{ kind: "session", row: session },
			...entries.map((row) => ({ kind: "entry" as const, row })),
			...sets.map((row) => ({ kind: "set" as const, row })),
		],
	};
}

export const setsOf = (s: ActiveSession, entryId: string) =>
	s.sets
		.filter((x) => x.sessionExerciseId === entryId)
		.sort((a, b) => a.position - b.position);

const touchSession = (s: ActiveSession, now: number): SessionRow => ({
	...s.session,
	updatedAt: now,
});

function replaceSet(s: ActiveSession, row: SetRow): ActiveSession {
	return { ...s, sets: s.sets.map((x) => (x.id === row.id ? row : x)) };
}

export function addExercise(
	s: ActiveSession,
	ctx: Ctx,
	exerciseId: string,
): Step {
	const position = s.entries.reduce((m, e) => Math.max(m, e.position + 1), 0);
	const restSeconds =
		ctx.exercises.get(exerciseId)?.mechanic === "isolation"
			? ctx.settings.rest.accessory
			: ctx.settings.rest.secondary;
	const entry = newEntry(
		s.session.id,
		exerciseId,
		position,
		{ ...DEFAULT_PLAN, restSeconds },
		ctx.now,
	);
	const last = lastWorking(ctx, exerciseId);
	const count = Math.max(1, Math.min(last.length || DEFAULT_PLAN.sets, 6));
	const sets = Array.from({ length: count }, (_, i) => {
		const prev = last[Math.min(i, last.length - 1)];
		return newSet(
			entry,
			i,
			{ weightKg: prev?.weightKg ?? null, reps: prev?.reps ?? null },
			ctx.now,
		);
	});
	return {
		state: { ...s, entries: [...s.entries, entry], sets: [...s.sets, ...sets] },
		changes: [
			{ kind: "entry", row: entry },
			...sets.map((row) => ({ kind: "set" as const, row })),
		],
	};
}

/** One tap: another set like the last one. */
export function addSet(s: ActiveSession, entryId: string, now: number): Step {
	const entry = s.entries.find((e) => e.id === entryId);
	if (!entry) return { state: s, changes: [] };
	const existing = setsOf(s, entryId);
	const last =
		existing.filter((x) => x.setType !== "warmup").at(-1) ?? existing.at(-1);
	const ghost = {
		weightKg: last?.weightKg ?? last?.targetWeightKg ?? entry.targetLoadKg,
		reps: last?.reps ?? last?.targetReps ?? entry.targetRepMax,
	};
	const position = existing.reduce((m, x) => Math.max(m, x.position + 1), 0);
	const row = newSet(entry, position, ghost, now);
	return {
		state: { ...s, sets: [...s.sets, row] },
		changes: [{ kind: "set", row }],
	};
}

/** Insert warm-up sets before the first working set of an exercise. */
export function addWarmups(
	s: ActiveSession,
	entryId: string,
	warmups: { weightKg: number; reps: number }[],
	now: number,
): Step {
	const entry = s.entries.find((e) => e.id === entryId);
	if (!entry || warmups.length === 0) return { state: s, changes: [] };
	const existing = setsOf(s, entryId).filter(
		(x) => !(x.setType === "warmup" && x.completedAt == null),
	);
	const removed = setsOf(s, entryId)
		.filter((x) => x.setType === "warmup" && x.completedAt == null)
		.map((x) => ({ ...x, deletedAt: now, updatedAt: now }));
	const created = warmups.map((w, i) => newSet(entry, i, w, now, "warmup"));
	const shifted = existing.map((x, i) => ({
		...x,
		position: warmups.length + i,
		updatedAt: now,
	}));
	const others = s.sets.filter((x) => x.sessionExerciseId !== entryId);
	return {
		state: { ...s, sets: [...others, ...created, ...shifted] },
		changes: [...removed, ...created, ...shifted].map((row) => ({
			kind: "set" as const,
			row,
		})),
	};
}

export function updateSet(
	s: ActiveSession,
	setId: string,
	patch: Partial<
		Pick<SetRow, "weightKg" | "reps" | "rpe" | "rir" | "setType" | "notes">
	>,
	now: number,
): Step {
	const cur = s.sets.find((x) => x.id === setId);
	if (!cur) return { state: s, changes: [] };
	const row = { ...cur, ...patch, updatedAt: now };
	return { state: replaceSet(s, row), changes: [{ kind: "set", row }] };
}

/** One tap: done, with the ghost values when nothing was typed. Tapping again undoes it. */
export function toggleComplete(
	s: ActiveSession,
	setId: string,
	now: number,
): Step & { completed: boolean } {
	const cur = s.sets.find((x) => x.id === setId);
	if (!cur) return { state: s, changes: [], completed: false };
	if (cur.completedAt != null) {
		const row = { ...cur, completedAt: null, updatedAt: now };
		return {
			state: replaceSet(s, row),
			changes: [{ kind: "set", row }],
			completed: false,
		};
	}
	const weightKg = cur.weightKg ?? cur.targetWeightKg;
	const reps = cur.reps ?? cur.targetReps;
	if (reps == null) return { state: s, changes: [], completed: false };
	const row = {
		...cur,
		weightKg: weightKg ?? 0,
		reps,
		completedAt: now,
		updatedAt: now,
	};
	return {
		state: replaceSet(s, row),
		changes: [{ kind: "set", row }],
		completed: true,
	};
}

export function deleteSet(s: ActiveSession, setId: string, now: number): Step {
	const cur = s.sets.find((x) => x.id === setId);
	if (!cur) return { state: s, changes: [] };
	return {
		state: { ...s, sets: s.sets.filter((x) => x.id !== setId) },
		changes: [{ kind: "set", row: { ...cur, deletedAt: now, updatedAt: now } }],
	};
}

export function removeExercise(
	s: ActiveSession,
	entryId: string,
	now: number,
): Step {
	const entry = s.entries.find((e) => e.id === entryId);
	if (!entry) return { state: s, changes: [] };
	return {
		state: {
			...s,
			entries: s.entries.filter((e) => e.id !== entryId),
			sets: s.sets.filter((x) => x.sessionExerciseId !== entryId),
		},
		changes: [
			{ kind: "entry", row: { ...entry, deletedAt: now, updatedAt: now } },
		],
	};
}

/**
 * Swap an exercise mid-session (machine taken, something hurts). Done sets stay with the
 * original exercise; the remaining sets move to the new one, placed right after it. The new
 * entry records what it replaced (planned-vs-actual).
 */
export function swapExercise(
	s: ActiveSession,
	ctx: Ctx,
	entryId: string,
	exerciseId: string,
): Step {
	const old = s.entries.find((e) => e.id === entryId);
	if (!old || old.exerciseId === exerciseId) return { state: s, changes: [] };
	const now = ctx.now;
	const oldSets = setsOf(s, entryId);
	const done = oldSets.filter((x) => x.completedAt != null);
	const todo = oldSets.filter(
		(x) => x.completedAt == null && x.setType !== "warmup",
	);
	const entry: EntryRow = {
		...newEntry(s.session.id, exerciseId, old.position + 1, old, now),
		supersetGroup: old.supersetGroup,
		replacedExerciseId: old.exerciseId,
		targetLoadKg: null,
	};
	const plan = {
		sets: Math.max(1, todo.length),
		repMin: old.targetRepMin ?? 8,
		repMax: old.targetRepMax ?? 12,
		targetRir: old.targetRir,
		targetLoadKg: null,
	};
	const ghosts = plannedSets(ctx, exerciseId, plan);
	const created = ghosts.map((g, i) => newSet(entry, i, g, now));
	const removedSets = oldSets
		.filter((x) => x.completedAt == null)
		.map((x) => ({ ...x, deletedAt: now, updatedAt: now }));
	const shifted = s.entries
		.filter((e) => e.id !== entryId && e.position > old.position)
		.map((e) => ({ ...e, position: e.position + 1, updatedAt: now }));
	const keepOld = done.length > 0;
	const oldRow = keepOld ? old : { ...old, deletedAt: now, updatedAt: now };
	const entries = [
		...s.entries.filter((e) => e.id !== entryId && e.position <= old.position),
		...(keepOld ? [old] : []),
		entry,
		...shifted,
	].sort((a, b) => a.position - b.position);
	const removedIds = new Set(removedSets.map((x) => x.id));
	return {
		state: {
			...s,
			entries,
			sets: [...s.sets.filter((x) => !removedIds.has(x.id)), ...created],
		},
		changes: [
			...(keepOld ? [] : [{ kind: "entry" as const, row: oldRow }]),
			{ kind: "entry", row: entry },
			...shifted.map((row) => ({ kind: "entry" as const, row })),
			...removedSets.map((row) => ({ kind: "set" as const, row })),
			...created.map((row) => ({ kind: "set" as const, row })),
		],
	};
}

export function updateEntry(
	s: ActiveSession,
	entryId: string,
	patch: Partial<Pick<EntryRow, "notes" | "restSeconds">>,
	now: number,
): Step {
	const cur = s.entries.find((e) => e.id === entryId);
	if (!cur) return { state: s, changes: [] };
	const row = { ...cur, ...patch, updatedAt: now };
	return {
		state: {
			...s,
			entries: s.entries.map((e) => (e.id === entryId ? row : e)),
		},
		changes: [{ kind: "entry", row }],
	};
}

export function updateSession(
	s: ActiveSession,
	patch: Partial<Pick<SessionRow, "notes" | "title" | "sessionRpe">>,
	now: number,
): Step {
	const row = { ...touchSession(s, now), ...patch };
	return { state: { ...s, session: row }, changes: [{ kind: "session", row }] };
}

/** Finish: unfinished sets are dropped (they never happened), the session gets its end time. */
export function finishSession(s: ActiveSession, now: number): Step {
	const dropped = s.sets
		.filter((x) => x.completedAt == null)
		.map((x) => ({ ...x, deletedAt: now, updatedAt: now }));
	const session = { ...touchSession(s, now), endedAt: now };
	return {
		state: { ...s, session, sets: s.sets.filter((x) => x.completedAt != null) },
		changes: [
			...dropped.map((row) => ({ kind: "set" as const, row })),
			{ kind: "session", row: session },
		],
	};
}

export function discardSession(s: ActiveSession, now: number): Step {
	const session = { ...touchSession(s, now), deletedAt: now };
	return {
		state: { ...s, session },
		changes: [{ kind: "session", row: session }],
	};
}

/**
 * Rest after completing a set. In a superset, go straight to the next exercise of the round
 * and rest after the last one.
 */
export function restAfter(
	s: ActiveSession,
	setId: string,
): { seconds: number; nextLabel: string | null } {
	const set = s.sets.find((x) => x.id === setId);
	const entry = s.entries.find((e) => e.id === set?.sessionExerciseId);
	if (!set || !entry) return { seconds: 0, nextLabel: null };
	if (entry.supersetGroup) {
		const group = s.entries
			.filter((e) => e.supersetGroup === entry.supersetGroup)
			.sort((a, b) => a.position - b.position);
		if (group.at(-1)?.id !== entry.id) return { seconds: 0, nextLabel: null };
	}
	return {
		seconds:
			set.setType === "warmup"
				? Math.min(60, entry.restSeconds)
				: entry.restSeconds,
		nextLabel: null,
	};
}

/** PRs this set beats, against all history plus the sets already done this session. */
export function prsFor(
	s: ActiveSession,
	boot: Pick<Bootstrap, "bests">,
	setId: string,
): PrHit[] {
	const set = s.sets.find((x) => x.id === setId);
	if (!set || set.completedAt == null) return [];
	let bests: Bests = boot.bests[set.exerciseId] ?? emptyBests();
	const earlier = s.sets
		.filter(
			(x) =>
				x.exerciseId === set.exerciseId &&
				x.id !== setId &&
				x.completedAt != null &&
				x.completedAt <= (set.completedAt ?? 0),
		)
		.sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0));
	for (const x of earlier) bests = applySet(bests, x as PrSet);
	return prsForSet(bests, set as PrSet);
}

/**
 * Fold a finished session into the cached bootstrap, so the next session's ghost values,
 * load suggestions and PRs are right even before the phone is back online.
 */
export function foldSession(boot: Bootstrap, s: ActiveSession): Bootstrap {
	if (s.session.deletedAt != null) return boot;
	const done = s.sets.filter((x) => x.completedAt != null);
	const lastPerformance = { ...boot.lastPerformance };
	const recentE1rms = { ...boot.recentE1rms };
	const bests = { ...boot.bests };
	const byExercise = new Map<string, SetRow[]>();
	for (const x of done)
		byExercise.set(x.exerciseId, [...(byExercise.get(x.exerciseId) ?? []), x]);
	const order = new Map(s.entries.map((e) => [e.id, e.position]));
	for (const [exerciseId, sets] of byExercise) {
		sets.sort(
			(a, b) =>
				(order.get(a.sessionExerciseId) ?? 0) -
					(order.get(b.sessionExerciseId) ?? 0) || a.position - b.position,
		);
		lastPerformance[exerciseId] = {
			sessionId: s.session.id,
			startedAt: s.session.startedAt,
			sets: sets.map(({ setType, weightKg, reps, rpe, rir }) => ({
				setType,
				weightKg,
				reps,
				rpe,
				rir,
			})),
		};
		const best = sets
			.filter((x) => x.setType !== "warmup")
			.reduce<number | null>((m, x) => {
				const v = e1rmOfSet(x);
				return v == null ? m : Math.max(m ?? 0, round1(v));
			}, null);
		if (best != null)
			recentE1rms[exerciseId] = [
				...(recentE1rms[exerciseId] ?? []),
				best,
			].slice(-3);
		let b = bests[exerciseId] ?? emptyBests();
		for (const x of [...sets].sort(
			(p, q) => (p.completedAt ?? 0) - (q.completedAt ?? 0),
		))
			b = applySet(b, x as PrSet);
		bests[exerciseId] = b;
	}
	const programme = boot.programme && {
		...boot.programme,
		sessions: boot.programme.sessions.map((p) =>
			p.id === s.session.routineId ? { ...p, doneSessionId: s.session.id } : p,
		),
	};
	return {
		...boot,
		lastPerformance,
		recentE1rms,
		bests,
		programme,
		activeSession: null,
	};
}
