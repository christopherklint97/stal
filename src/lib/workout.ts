// The workout being logged, as pure state transitions. Each returns the new state and the rows
// that changed; the caller writes those to the outbox first (src/lib/app-store.ts).

import type { SetMode } from "#/components/workout/set-row.tsx";
import type { Phase } from "#/engine/comeback.ts";
import { e1rmOfSet, round1 } from "#/engine/e1rm.ts";
import type { SessionPlan } from "#/engine/health/session.ts";
import { nextUp } from "#/engine/health/week.ts";
import { LOWER_BODY } from "#/engine/muscles.ts";
import {
	type LiftState,
	type Prescription,
	prescribe,
} from "#/engine/progression.ts";
import {
	type Checkin,
	type ReadinessLevel,
	readinessLevel,
} from "#/engine/readiness.ts";
import {
	applySet,
	type Bests,
	emptyBests,
	type PrHit,
	type PrSet,
	prsForSet,
} from "#/engine/records.ts";
import { isoOf, localDay } from "#/engine/run/days.ts";
import type { GymSettings, LoadType } from "#/engine/settings.ts";
import type {
	ActiveSession,
	Bootstrap,
	ExerciseSummary,
	RoutineDto,
	RoutineExerciseDto,
} from "./api-types.ts";
import { uuidv7 } from "./ids.ts";
import { exposureOf, foldExposure } from "./lift-state.ts";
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
	/** Per exercise LP stalls and recent exposures (src/engine/progression.ts). */
	liftStates: Record<string, LiftState>;
	/** Phase of the programme week the session belongs to; null outside a programme. */
	phase: Phase | null;
	/** The week was turned into a reactive deload. */
	reactiveDeload: boolean;
	/** Today's readiness check-in level, if one was given. */
	readiness: ReadinessLevel | null;
};

type CtxSource = Pick<
	Bootstrap,
	"settings" | "exercises" | "lastPerformance" | "recentE1rms" | "programme"
> & { liftStates?: Bootstrap["liftStates"] };

/** Workout context for a routine (its programme week decides phase and load factor). */
export function ctxFor(
	boot: CtxSource,
	routineId: string | null,
	now: number,
	opts: { tz?: string; readiness?: ReadinessLevel | null } = {},
): Ctx {
	const planned = boot.programme?.sessions.find((p) => p.id === routineId);
	const week = boot.programme?.weeks.find((w) => w.week === planned?.week);
	return {
		now,
		tz: opts.tz ?? "UTC",
		settings: boot.settings,
		exercises: new Map(boot.exercises.map((e) => [e.id, e])),
		lastPerformance: boot.lastPerformance,
		recentE1rms: boot.recentE1rms,
		baselineE1rm: boot.programme?.baselineE1rm ?? {},
		loadMultiplier: week?.loadMultiplier ?? 1,
		liftStates: boot.liftStates ?? {},
		phase: week?.phase ?? null,
		reactiveDeload: Boolean(week?.reactiveDeload),
		readiness: opts.readiness ?? null,
	};
}

/** Level of a check-in against the earlier ones (personal baseline). */
export function readinessOf(
	c: Checkin,
	earlier: readonly Checkin[],
): ReadinessLevel {
	return readinessLevel(c, earlier).level;
}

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
> & { role?: RoutineExerciseDto["role"] };

/** The engine's prescription for a planned exercise in this context. */
export function prescriptionFor(
	ctx: Ctx,
	exerciseId: string,
	plan: Plan,
): Prescription {
	const ex = ctx.exercises.get(exerciseId);
	return prescribe({
		plan: {
			sets: plan.sets,
			repMin: plan.repMin,
			repMax: plan.repMax,
			targetRir: plan.targetRir,
			targetLoadKg: plan.targetLoadKg,
			role: plan.role ?? "accessory",
		},
		loadType: loadTypeIn(ctx, exerciseId),
		lowerBody: (ex?.primary ?? []).some((m) => LOWER_BODY.has(m)),
		phase: ctx.phase,
		reactiveDeload: ctx.reactiveDeload,
		loadMultiplier: ctx.loadMultiplier,
		state: ctx.liftStates[exerciseId],
		baselineE1rm: ctx.baselineE1rm[exerciseId] ?? null,
		readiness: ctx.readiness,
		settings: ctx.settings,
	});
}

/** Ghost values for the working sets of a planned exercise, with the reason. */
export function plannedSets(
	ctx: Ctx,
	exerciseId: string,
	plan: Plan,
): {
	sets: { weightKg: number | null; reps: number | null }[];
	prescription: Prescription;
} {
	const p = prescriptionFor(ctx, exerciseId, plan);
	const last = lastWorking(ctx, exerciseId);
	return {
		prescription: p,
		sets: p.sets.map((s, i) => {
			const prev = last[Math.min(i, last.length - 1)];
			// No computable load (calibration): last time's weight is the best hint.
			if (s.kg == null && prev?.weightKg != null)
				return { weightKg: prev.weightKg, reps: prev.reps ?? s.reps };
			return { weightKg: s.kg, reps: s.reps };
		}),
	};
}

function newEntry(
	sessionId: string,
	exerciseId: string,
	position: number,
	plan: Partial<RoutineExerciseDto>,
	now: number,
	prescription?: Prescription,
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
		progression: prescription?.mode ?? null,
		targetReason: prescription?.text.slice(0, 200) ?? null,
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
		/** Pre-workout check-in (also already applied to `ctx.readiness`). */
		checkin?: Checkin | null;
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
		readinessSleep: from.checkin?.sleep ?? null,
		readinessSoreness: from.checkin?.soreness ?? null,
		readinessStress: from.checkin?.stress ?? null,
		muscleFeedback: null,
		updatedAt: ctx.now,
		deletedAt: null,
	};
	const entries: EntryRow[] = [];
	const sets: SetRow[] = [];
	for (const [i, re] of (from.routine?.exercises ?? []).entries()) {
		const planned = plannedSets(ctx, re.exerciseId, re);
		const entry = newEntry(
			session.id,
			re.exerciseId,
			i,
			re,
			ctx.now,
			planned.prescription,
		);
		entries.push(entry);
		for (const [j, g] of planned.sets.entries())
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

/**
 * Start a Health & energy session from a ready-made plan (src/engine/health/session.ts): the
 * targets are already worked out, so nothing is prescribed here. Timed exercises get seconds,
 * band exercises the planned band, circuits one set per round.
 */
export function startPlanned(
	ctx: Pick<Ctx, "now" | "tz">,
	from: {
		plan: SessionPlan;
		title: string;
		planItem: string;
		checkin?: Checkin | null;
	},
): Step {
	const session: SessionRow = {
		id: uuidv7(ctx.now),
		routineId: null,
		programmeId: null,
		title: from.title,
		startedAt: ctx.now,
		endedAt: null,
		tz: ctx.tz,
		notes: "",
		sessionRpe: null,
		readinessSleep: from.checkin?.sleep ?? null,
		readinessSoreness: from.checkin?.soreness ?? null,
		readinessStress: from.checkin?.stress ?? null,
		muscleFeedback: null,
		planItem: from.planItem,
		updatedAt: ctx.now,
		deletedAt: null,
	};
	const entries: EntryRow[] = [];
	const sets: SetRow[] = [];
	const circuit = from.plan.format === "circuit";
	for (const [i, e] of from.plan.exercises.entries()) {
		const entry: EntryRow = {
			...newEntry(
				session.id,
				e.exerciseId,
				i,
				{
					sets: e.sets,
					repMin: e.timed ? null : e.repMin,
					repMax: e.timed ? null : e.repMax,
					targetRir: e.targetRir,
					targetLoadKg: e.loadKg,
					restSeconds: e.restS,
					supersetGroup: circuit ? "c" : e.supersetGroup,
				} as Partial<RoutineExerciseDto>,
				ctx.now,
			),
			progression: "health",
			targetReason: e.reason,
			slot: e.slot,
			effort: null,
		};
		entries.push(entry);
		for (let j = 0; j < e.sets; j++)
			sets.push({
				...newSet(
					entry,
					j,
					{ weightKg: e.loadKg, reps: e.timed ? null : e.target },
					ctx.now,
				),
				band: e.band,
				seconds: null,
				targetSeconds: e.timed ? e.target : null,
			});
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
	const row: SetRow = {
		...newSet(entry, position, ghost, now),
		// Health & energy rows carry their band and timing over to the extra set.
		...(last?.band != null ? { band: last.band } : {}),
		...(last?.targetSeconds != null || last?.seconds != null
			? {
					reps: null,
					targetReps: null,
					targetSeconds: last.seconds ?? last.targetSeconds ?? null,
				}
			: {}),
	};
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
		Pick<
			SetRow,
			| "weightKg"
			| "reps"
			| "rpe"
			| "rir"
			| "setType"
			| "notes"
			| "band"
			| "seconds"
		>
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
	// Holds and carries are timed: seconds instead of reps.
	const timed = cur.targetSeconds != null || cur.seconds != null;
	const reps = timed ? cur.reps : (cur.reps ?? cur.targetReps);
	const seconds = timed ? (cur.seconds ?? cur.targetSeconds ?? null) : null;
	if (reps == null && seconds == null)
		return { state: s, changes: [], completed: false };
	const row = {
		...cur,
		weightKg: weightKg ?? 0,
		reps: reps ?? null,
		...(timed ? { seconds } : {}),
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
	const plan = {
		sets: Math.max(1, todo.length),
		repMin: old.targetRepMin ?? 8,
		repMax: old.targetRepMax ?? 12,
		targetRir: old.targetRir,
		targetLoadKg: null,
	};
	const planned = plannedSets(ctx, exerciseId, plan);
	const entry: EntryRow = {
		...newEntry(
			s.session.id,
			exerciseId,
			old.position + 1,
			old,
			now,
			planned.prescription,
		),
		supersetGroup: old.supersetGroup,
		replacedExerciseId: old.exerciseId,
		targetLoadKg: null,
	};
	const created = planned.sets.map((g, i) => newSet(entry, i, g, now));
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
	patch: Partial<Pick<EntryRow, "notes" | "restSeconds" | "effort">>,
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
	patch: Partial<
		Pick<SessionRow, "notes" | "title" | "sessionRpe" | "muscleFeedback">
	>,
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
 * Rest after completing a set. In a superset going round by round (A1, B1, A2, B2), go straight
 * to the next exercise of the round and rest after the last one. The round is read from what is
 * done, not assumed: when the next exercise isn't behind, or the same exercise was just done
 * twice in a row (straight sets in a superset), rest as usual.
 */
export function restAfter(
	s: ActiveSession,
	setId: string,
): { seconds: number; nextLabel: string | null } {
	const set = s.sets.find((x) => x.id === setId);
	const entry = s.entries.find((e) => e.id === set?.sessionExerciseId);
	if (!set || !entry) return { seconds: 0, nextLabel: null };
	if (set.setType === "warmup")
		return { seconds: Math.min(60, entry.restSeconds), nextLabel: null };
	if (entry.supersetGroup && supersetGoesOn(s, entry, set))
		return { seconds: 0, nextLabel: null };
	return { seconds: entry.restSeconds, nextLabel: null };
}

/** The next exercise of a superset round is still to do, and she is going round by round. */
function supersetGoesOn(
	s: ActiveSession,
	entry: EntryRow,
	set: SetRow,
): boolean {
	const group = s.entries
		.filter((e) => e.supersetGroup === entry.supersetGroup)
		.sort((a, b) => a.position - b.position);
	const next = group[group.findIndex((e) => e.id === entry.id) + 1];
	if (!next) return false;
	const at = set.completedAt ?? Number.POSITIVE_INFINITY;
	const working = (e: EntryRow) =>
		s.sets.filter(
			(x) => x.sessionExerciseId === e.id && x.setType !== "warmup",
		);
	const doneBy = (e: EntryRow) =>
		working(e).filter(
			(x) => x.id === set.id || (x.completedAt != null && x.completedAt <= at),
		).length;
	const behind =
		doneBy(next) < doneBy(entry) &&
		working(next).some((x) => x.completedAt == null);
	// The set done just before this one in the group: the same exercise means straight sets.
	const ids = new Set(group.map((e) => e.id));
	const before = s.sets
		.filter(
			(x) =>
				ids.has(x.sessionExerciseId) &&
				x.id !== set.id &&
				x.setType !== "warmup" &&
				x.completedAt != null &&
				x.completedAt <= at,
		)
		.sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0))
		.at(-1);
	return behind && before?.sessionExerciseId !== entry.id;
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
/**
 * A finished Health & energy session ticks its week-queue item off locally (offline too); the
 * next bootstrap brings the server's view, which also reshuffles.
 */
function foldHealth(
	health: Bootstrap["health"],
	s: ActiveSession,
	any: boolean,
): Bootstrap["health"] {
	const [week, itemId] = (s.session.planItem ?? "").split(":");
	if (!health || !any || week !== health.weekStart || !itemId) return health;
	const item = health.queue.find((q) => q.id === itemId);
	if (!item || item.done) return health;
	const queue = health.queue.map((q) =>
		q.id === itemId ? { ...q, done: true } : q,
	);
	const done = new Set(queue.filter((q) => q.done).map((q) => q.id));
	return {
		...health,
		queue,
		nextUp: nextUp(queue, done, item.kind === "strength")?.id ?? null,
		progress: {
			...health.progress,
			strength: health.progress.strength + (item.kind === "strength" ? 1 : 0),
			mobility: health.progress.mobility + (item.kind === "mobility" ? 1 : 0),
		},
	};
}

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
	let liftStates = boot.liftStates ?? {};
	for (const e of s.entries) {
		if (e.deletedAt != null) continue;
		liftStates = foldExposure(
			liftStates,
			e.exerciseId,
			exposureOf(
				e,
				s.session.startedAt,
				done.filter((x) => x.sessionExerciseId === e.id),
			),
		);
	}
	const {
		readinessSleep: sleep,
		readinessSoreness: soreness,
		readinessStress: stress,
	} = s.session;
	const engine =
		boot.engine && sleep != null && soreness != null && stress != null
			? {
					...boot.engine,
					checkins: [
						...boot.engine.checkins,
						{ at: s.session.startedAt, sleep, soreness, stress },
					],
				}
			: boot.engine;
	// Today's "done" and week strip read these, offline too.
	const doneOn = isoOf(localDay(s.session.startedAt, s.session.tz));
	const working = done.filter((x) => x.setType !== "warmup");
	const programme = boot.programme && {
		...boot.programme,
		sessions: boot.programme.sessions.map((p) =>
			p.id === s.session.routineId
				? { ...p, doneSessionId: s.session.id, doneOn }
				: p,
		),
		recent: [
			...(boot.programme.recent ?? []).filter((r) => r.id !== s.session.id),
			{
				id: s.session.id,
				title: s.session.title,
				date: doneOn,
				minutes: Math.round(
					((s.session.endedAt ?? s.session.startedAt) - s.session.startedAt) /
						60_000,
				),
				sets: working.length,
				exercises: new Set(working.map((x) => x.exerciseId)).size,
			},
		],
	};
	return {
		...boot,
		health: foldHealth(boot.health, s, done.length > 0),
		lastPerformance,
		recentE1rms,
		bests,
		liftStates,
		engine,
		programme,
		activeSession: null,
	};
}

/**
 * How an entry's sets are logged, from its sets and the exercise's load type. The library only
 * reports band and bodyweight load types to someone with the Health & energy plan or bands.
 */
export function setModeOf(
	sets: SetRow[],
	exercise: ExerciseSummary | undefined,
	health: boolean,
): SetMode {
	if (sets.some((s) => s.targetSeconds != null || s.seconds != null))
		return "time";
	if (exercise?.loadType === "band" || sets.some((s) => s.band != null))
		return "band";
	if (health && exercise?.loadType === "bodyweight") return "reps";
	return "kg";
}
