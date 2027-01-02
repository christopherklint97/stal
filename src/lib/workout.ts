// The workout being logged, as pure state transitions. Each returns the new state and the rows
// that changed; the caller writes those to the outbox first (src/lib/app-store.ts).

import type { SetMode } from "#/components/workout/set-row.tsx";
import { type Phase, plannedRest } from "#/engine/comeback.ts";
import { lastSetAt, workoutMs } from "#/engine/duration.ts";
import { e1rmOfSet, rirOf, round1 } from "#/engine/e1rm.ts";
import {
	estimateE1rm,
	type StrengthRef,
	strengthRefs,
} from "#/engine/estimate.ts";
import { GROUP_OF } from "#/engine/groups.ts";
import { LADDERS, type Pattern } from "#/engine/health/ladders.ts";
import type { PlannedExercise, SessionPlan } from "#/engine/health/session.ts";
import { nextUp } from "#/engine/health/week.ts";
import { LOWER_BODY } from "#/engine/muscles.ts";
import { minLoad } from "#/engine/plates.ts";
import {
	type LiftState,
	type Prescription,
	prescribe,
	type StartEstimate,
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
import {
	addedKg,
	type GymSettings,
	isBodyweightLoad,
	type LoadType,
} from "#/engine/settings.ts";
import { isTimedEntry, isTimedSet, timedTarget } from "#/engine/timed.ts";
import {
	type WarmupInput,
	type WarmupPlan,
	warmupPlan,
} from "#/engine/warmup.ts";
import type {
	ActiveSession,
	Bootstrap,
	ExerciseSummary,
	RoutineDto,
	RoutineExerciseDto,
} from "./api-types.ts";
import { extraOf } from "./extra.ts";
import { uuidv7 } from "./ids.ts";
import { exposureOf, foldExposure } from "./lift-state.ts";
import {
	begunWorkout,
	type EntryRow,
	type SessionRow,
	type SetRow,
	type SetType,
} from "./sync-ops.ts";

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
	/** On the Health & energy goal: no start estimates anywhere (plain loads only). */
	healthGoal?: boolean;
	/** When the programme's comeback ramp started (ms); null without one. */
	rampStartAt?: number | null;
};

type CtxSource = Pick<
	Bootstrap,
	"settings" | "exercises" | "lastPerformance" | "recentE1rms" | "programme"
> & { liftStates?: Bootstrap["liftStates"]; goal?: Bootstrap["goal"] };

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
		healthGoal: boot.goal === "health",
		rampStartAt: rampStartOf(boot.programme),
	};
}

/**
 * Start of the programme's comeback ramp, when it opens with ramp-in weeks: the earliest moment
 * its start date begins in any time zone (UTC+14), so a first session is never "before" it.
 */
function rampStartOf(p: CtxSource["programme"]): number | null {
	if (!p?.weeks.some((w) => w.phase === "ramp_in")) return null;
	const t = Date.parse(`${p.startDate}T00:00:00Z`);
	return Number.isFinite(t) ? t - 14 * 3_600_000 : null;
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

/**
 * lastWorking as ghost loads: for bodyweight work only weight added counts, so a set logged at
 * bodyweight alone (empty, or 0 from before) gives no ghost weight.
 */
function lastWorkingLoads(
	ctx: Pick<Ctx, "lastPerformance" | "exercises">,
	exerciseId: string,
) {
	const last = lastWorking(ctx, exerciseId);
	if (!isBodyweightLoad(ctx.exercises.get(exerciseId))) return last;
	return last.map((x) => ({ ...x, weightKg: addedKg(x.weightKg) }));
}

type Plan = Pick<
	RoutineExerciseDto,
	"sets" | "repMin" | "repMax" | "targetRir" | "targetLoadKg"
> & { role?: RoutineExerciseDto["role"] };

/** Logged at least once (or a baseline was entered): the engine has something to go on. */
export function hasHistory(ctx: Ctx, exerciseId: string): boolean {
	return (
		(ctx.liftStates[exerciseId]?.exposures.length ?? 0) > 0 ||
		lastWorking(ctx, exerciseId).length > 0 ||
		(ctx.recentE1rms[exerciseId]?.length ?? 0) > 0 ||
		ctx.baselineE1rm[exerciseId] != null
	);
}

const refCache = new WeakMap<Ctx, StrengthRef[]>();

/** Every logged lift's current strength, once per context. */
function refsOf(ctx: Ctx): StrengthRef[] {
	const cached = refCache.get(ctx);
	if (cached) return cached;
	const refs = strengthRefs({
		exposures: Object.fromEntries(
			Object.entries(ctx.liftStates).map(([id, st]) => [id, st.exposures]),
		),
		lastSessions: Object.fromEntries(
			Object.entries(ctx.lastPerformance).map(([id, p]) => [
				id,
				{
					at: p.startedAt,
					sets: p.sets.map((x) => ({
						setType: x.setType,
						kg: x.weightKg,
						reps: x.reps,
						rir: rirOf(x),
					})),
				},
			]),
		),
		recentE1rms: ctx.recentE1rms,
		baselines: ctx.baselineE1rm,
	});
	refCache.set(ctx, refs);
	return refs;
}

/**
 * Starting point for an exercise never logged (src/engine/estimate.ts): from the closest related
 * lift, or the lightest load when nothing related is logged. Null once there is history.
 */
export function startEstimate(
	ctx: Ctx,
	exerciseId: string,
): StartEstimate | null {
	if (ctx.healthGoal || hasHistory(ctx, exerciseId)) return null;
	const target = ctx.exercises.get(exerciseId);
	if (!target) return null;
	const refs = refsOf(ctx).flatMap((r) => {
		const exercise = ctx.exercises.get(r.exerciseId);
		return exercise ? [{ ...r, exercise }] : [];
	});
	const est = estimateE1rm(target, refs);
	if (!est) return { e1rm: null, from: null };
	return {
		e1rm: est.e1rm,
		from: {
			id: est.fromId,
			name: ctx.exercises.get(est.fromId)?.name ?? est.fromId,
		},
		fromE1rm: est.fromE1rm,
		factor: est.factor,
		maxKg: est.maxKg,
	};
}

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
		estimate: startEstimate(ctx, exerciseId),
		healthGoal: ctx.healthGoal,
		now: ctx.now,
		rampStartAt: ctx.rampStartAt ?? null,
	});
}

/**
 * Where a ghost weight came from, in priority order: the engine ("engine", or for a lift never
 * logged "estimate:<source lift id>" / "lightest"), the same set last session ("last"), the
 * previous set in this session ("previous").
 */
export type GhostSource =
	"engine" | "last" | "previous" | "lightest" | `estimate:${string}`;

export type Ghost = {
	weightKg: number | null;
	reps: number | null;
	source?: GhostSource | null;
	/** Timed exercises: seconds to hold or carry instead of reps. */
	seconds?: number | null;
};

/** Logged in seconds (src/engine/timed.ts): holds and carries. */
export const isTimedIn = (
	ctx: Pick<Ctx, "exercises">,
	exerciseId: string,
): boolean => ctx.exercises.get(exerciseId)?.timed === true;

/**
 * Sets for a timed exercise: the seconds to hold come from the shortest hold last time
 * (timedTarget). No load, no reps and no RIR: holds aren't prescribed like lifts.
 */
export function timedSets(
	ctx: Pick<Ctx, "lastPerformance" | "phase">,
	exerciseId: string,
	n: number,
): { sets: Ghost[]; text: string } {
	const held = lastWorking(ctx, exerciseId).flatMap((x) =>
		x.seconds != null ? [x.seconds] : [],
	);
	const t = timedTarget({ exerciseId, held, phase: ctx.phase });
	return {
		sets: Array.from({ length: Math.max(1, n) }, () => ({
			weightKg: null,
			reps: null,
			seconds: t.seconds,
		})),
		text: t.text,
	};
}

/** An entry made for a timed exercise: no rep range, load or RIR to show or progress. */
const timedEntry = (entry: EntryRow, text: string): EntryRow => ({
	...entry,
	targetRepMin: null,
	targetRepMax: null,
	targetRir: null,
	targetLoadKg: null,
	progression: "timed",
	targetReason: text.slice(0, 200),
});

/** The source of a prescription's loads. */
export function engineSource(p: Prescription): GhostSource {
	if (p.reason.code !== "estimate") return "engine";
	return p.reason.fromId ? `estimate:${p.reason.fromId}` : "lightest";
}

/** A stored source, read back (older rows and other writers may hold anything). */
export function parseSource(v: string | null | undefined):
	| { kind: "engine" | "last" | "previous" | "lightest" }
	| {
			kind: "estimate";
			fromId: string;
	  }
	| null {
	if (v === "engine" || v === "last" || v === "previous" || v === "lightest")
		return { kind: v };
	if (v?.startsWith("estimate:") && v.length > 9)
		return { kind: "estimate", fromId: v.slice(9) };
	return null;
}

/**
 * Ghost values for the working sets of a planned exercise, with the reason. Every set gets a
 * weight where one can be found: the engine's load, else the same set last session, else the
 * set before it.
 */
export function plannedSets(
	ctx: Ctx,
	exerciseId: string,
	plan: Plan,
): {
	sets: Ghost[];
	prescription: Prescription;
} {
	const p = prescriptionFor(ctx, exerciseId, plan);
	const last = lastWorkingLoads(ctx, exerciseId);
	const source = engineSource(p);
	const sets: Ghost[] = [];
	for (const [i, s] of p.sets.entries()) {
		const prev = last[Math.min(i, last.length - 1)];
		const before = sets.at(-1);
		if (s.kg != null) sets.push({ weightKg: s.kg, reps: s.reps, source });
		// No computable load (calibration): last time's weight is the best hint.
		else if (prev?.weightKg != null)
			sets.push({
				weightKg: prev.weightKg,
				reps: prev.reps ?? s.reps,
				source: "last",
			});
		else if (before?.weightKg != null)
			sets.push({
				weightKg: before.weightKg,
				reps: s.reps,
				source: "previous",
			});
		else sets.push({ weightKg: null, reps: s.reps, source: null });
	}
	return { prescription: p, sets };
}

function newEntry(
	sessionId: string,
	exerciseId: string,
	position: number,
	plan: Partial<Omit<RoutineExerciseDto, "warmup">>,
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
		// On a low-readiness day fewer sets are asked for: doing those is the target met.
		targetSets: prescription?.readiness
			? prescription.sets.length
			: (plan.sets ?? null),
		targetRepMin: plan.repMin ?? null,
		targetRepMax: plan.repMax ?? null,
		targetRir: plan.targetRir ?? null,
		targetLoadKg: plan.targetLoadKg ?? null,
		progression: prescription?.mode ?? null,
		targetReason: prescription?.text.slice(0, 200) ?? null,
		warmup: false,
		updatedAt: now,
		deletedAt: null,
	};
}

function newSet(
	entry: EntryRow,
	position: number,
	ghost: Ghost,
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
		targetSource: ghost.weightKg == null ? null : (ghost.source ?? null),
		...(ghost.seconds != null
			? { seconds: null, targetSeconds: ghost.seconds }
			: {}),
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
		/** An extra workout on top of the plan (src/lib/extra.ts): its plan item. */
		planItem?: string | null;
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
		...(from.planItem ? { planItem: from.planItem } : {}),
		updatedAt: ctx.now,
		deletedAt: null,
	};
	const entries: EntryRow[] = [];
	const sets: SetRow[] = [];
	// Warm-ups for the lifts the plan marks, unless they are turned off or this is the Health &
	// energy goal (her sessions are light circuits).
	const warm = ctx.settings.warmups && !ctx.healthGoal;
	for (const [i, re] of (from.routine?.exercises ?? []).entries()) {
		// The week's phase sets the rest (shorter in the ramp-in), whatever the stored routine
		// was generated with.
		const restSeconds = plannedRest(
			re,
			ctx.phase,
			ctx.settings,
			ctx.exercises.get(re.exerciseId)?.mechanic,
		);
		if (isTimedIn(ctx, re.exerciseId)) {
			const timed = timedSets(ctx, re.exerciseId, re.sets);
			const entry = timedEntry(
				newEntry(session.id, re.exerciseId, i, { ...re, restSeconds }, ctx.now),
				timed.text,
			);
			entries.push(entry);
			for (const [j, g] of timed.sets.entries())
				sets.push(newSet(entry, j, g, ctx.now));
			continue;
		}
		const planned = plannedSets(ctx, re.exerciseId, re);
		const entry: EntryRow = {
			...newEntry(
				session.id,
				re.exerciseId,
				i,
				{ ...re, restSeconds },
				ctx.now,
				planned.prescription,
			),
			warmup: warm && re.warmup,
		};
		entries.push(entry);
		const first = planned.sets[0];
		const ramp =
			entry.warmup && first?.weightKg != null && first.reps != null
				? warmupFor(
						ctx,
						{ entries, sets },
						entry,
						{ weightKg: first.weightKg, reps: first.reps },
						ctx.recentE1rms[re.exerciseId]?.at(-1) ?? null,
					)
				: null;
		const warmups = ramp?.sets ?? [];
		for (const [j, w] of warmups.entries())
			sets.push(newSet(entry, j, w, ctx.now, "warmup"));
		for (const [j, g] of planned.sets.entries())
			sets.push(newSet(entry, warmups.length + j, g, ctx.now));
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
		const warmups = e.warmup ?? [];
		for (const [j, w] of warmups.entries())
			sets.push(
				newSet(entry, j, { weightKg: w.kg, reps: w.reps }, ctx.now, "warmup"),
			);
		for (let j = 0; j < e.sets; j++)
			sets.push({
				...newSet(
					entry,
					warmups.length + j,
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
	const last = lastWorkingLoads(ctx, exerciseId);
	if (isTimedIn(ctx, exerciseId)) {
		const timed = timedSets(ctx, exerciseId, last.length || DEFAULT_PLAN.sets);
		const entry = timedEntry(
			newEntry(
				s.session.id,
				exerciseId,
				position,
				{ ...DEFAULT_PLAN, sets: timed.sets.length, restSeconds },
				ctx.now,
			),
			timed.text,
		);
		const sets = timed.sets.map((g, i) => newSet(entry, i, g, ctx.now));
		return {
			state: {
				...s,
				entries: [...s.entries, entry],
				sets: [...s.sets, ...sets],
			},
			changes: [
				{ kind: "entry", row: entry },
				...sets.map((row) => ({ kind: "set" as const, row })),
			],
		};
	}
	const loadType = loadTypeIn(ctx, exerciseId);
	// Never logged and loaded in kg: start from an estimate (a Health & energy session keeps
	// its own plain behaviour; an extra workout is a programme session).
	const fresh =
		last.length === 0 &&
		(!s.session.planItem || extraOf(s.session.planItem) != null) &&
		!ctx.healthGoal &&
		loadType !== "bodyweight" &&
		loadType !== "band" &&
		!hasHistory(ctx, exerciseId);
	const planned = fresh
		? plannedSets(ctx, exerciseId, { ...DEFAULT_PLAN, role: "accessory" })
		: null;
	const entry = newEntry(
		s.session.id,
		exerciseId,
		position,
		{ ...DEFAULT_PLAN, restSeconds },
		ctx.now,
		planned?.prescription,
	);
	const ghosts: Ghost[] =
		planned?.sets ??
		Array.from(
			{ length: Math.max(1, Math.min(last.length || DEFAULT_PLAN.sets, 6)) },
			(_, i) => {
				const prev = last[Math.min(i, last.length - 1)];
				return {
					weightKg: prev?.weightKg ?? null,
					reps: prev?.reps ?? null,
					source: "last" as const,
				};
			},
		);
	const sets = ghosts.map((g, i) => newSet(entry, i, g, ctx.now));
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
	const lastRow =
		existing.filter((x) => x.setType !== "warmup").at(-1) ?? existing.at(-1);
	// As it shows: a set following the one above it is copied with that ghost (ghostOf).
	const last = lastRow && { ...lastRow, ...ghostOf(entry, existing, lastRow) };
	const ghost: Ghost = {
		weightKg: last?.weightKg ?? last?.targetWeightKg ?? entry.targetLoadKg,
		reps: last?.reps ?? last?.targetReps ?? entry.targetRepMax,
		// Copied from the set before; its own ghost keeps the label it had.
		source:
			entry.progression === "health"
				? null
				: last?.weightKg != null
					? "previous"
					: last?.targetWeightKg != null
						? (parseSourceRaw(last.targetSource) ?? "previous")
						: "engine",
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
	// Holds and carries have no load to ramp up to.
	if (
		!entry ||
		warmups.length === 0 ||
		isTimedEntry(setsOf(s, entryId), undefined, entry)
	)
		return { state: s, changes: [] };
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
	const step = {
		state: { ...s, sets: [...others, ...created, ...shifted] },
		changes: [...removed, ...created, ...shifted].map((row) => ({
			kind: "set" as const,
			row,
		})),
	};
	// Added from the sheet: they follow the first working weight from now on.
	return withWarmupFlag(step, entryId, true, now);
}

/** Set whether an entry's warm-ups follow its first working weight (one entry row if changed). */
function withWarmupFlag(
	step: Step,
	entryId: string,
	warmup: boolean,
	now: number,
): Step {
	const cur = step.state.entries.find((e) => e.id === entryId);
	if (!cur || cur.warmup === warmup) return step;
	const row = { ...cur, warmup, updatedAt: Math.max(now, cur.updatedAt + 1) };
	return {
		state: {
			...step.state,
			entries: step.state.entries.map((e) => (e.id === entryId ? row : e)),
		},
		changes: [...step.changes, { kind: "entry", row }],
	};
}

/** Volume groups an exercise's primary muscles belong to (raw names where there is none). */
const groupsOf = (e: ExerciseSummary | undefined): Set<string> =>
	new Set((e?.primary ?? []).map((m) => GROUP_OF[m] ?? m));

/**
 * The ramp's inputs for an entry's first working weight (src/engine/warmup.ts). First of the
 * session: no earlier exercise has warm-ups or done sets. First for the muscle: no earlier
 * exercise trains the same primary muscle group. Null without the exercise in the library.
 */
export function warmupInputOf(
	exercises: Map<string, ExerciseSummary>,
	s: Pick<ActiveSession, "entries" | "sets">,
	entry: EntryRow,
	working: { weightKg: number; reps: number },
	e1rmKg: number | null,
): WarmupInput | null {
	const exercise = exercises.get(entry.exerciseId);
	if (!exercise) return null;
	const earlier = s.entries.filter(
		(e) => e.position < entry.position && e.deletedAt == null,
	);
	const ids = new Set(earlier.map((e) => e.id));
	const groups = groupsOf(exercise);
	return {
		workingKg: working.weightKg,
		workingReps: working.reps,
		loadType: exercise.loadType,
		mechanic:
			exercise.mechanic === "isolation" || exercise.mechanic === "compound"
				? exercise.mechanic
				: null,
		lowerBody: exercise.primary.some((m) => LOWER_BODY.has(m)),
		firstOfSession: !s.sets.some(
			(x) =>
				ids.has(x.sessionExerciseId) &&
				(x.setType === "warmup" || x.completedAt != null),
		),
		firstForMuscle: !earlier.some((e) =>
			[...groupsOf(exercises.get(e.exerciseId))].some((g) => groups.has(g)),
		),
		e1rmKg,
	};
}

function warmupFor(
	ctx: Pick<Ctx, "settings" | "exercises">,
	s: Pick<ActiveSession, "entries" | "sets">,
	entry: EntryRow,
	working: { weightKg: number; reps: number },
	e1rmKg: number | null,
): WarmupPlan | null {
	const input = warmupInputOf(ctx.exercises, s, entry, working, e1rmKg);
	return input ? warmupPlan(input, ctx.settings) : null;
}

/** What the ramp needs to be worked out again during the workout. */
export type WarmupCtx = Pick<Ctx, "settings" | "exercises" | "recentE1rms">;

const firstWorkingOf = (s: ActiveSession, entryId: string) =>
	setsOf(s, entryId).find((x) => x.setType !== "warmup");

/** A warm-up set nobody has done or typed into yet. */
const untouched = (x: SetRow) =>
	x.completedAt == null &&
	x.weightKg == null &&
	x.reps == null &&
	x.rpe == null &&
	x.rir == null;

/**
 * The entry's warm-up sets already make up this ramp (by their typed or ghost values), so
 * adding it again from the warm-up sheet would only repeat them.
 */
export function hasWarmups(
	s: ActiveSession,
	entryId: string,
	ramp: { weightKg: number; reps: number }[],
): boolean {
	const warm = setsOf(s, entryId).filter((x) => x.setType === "warmup");
	return (
		ramp.length > 0 &&
		warm.length === ramp.length &&
		warm.every(
			(x, i) =>
				(x.weightKg ?? x.targetWeightKg) === ramp[i].weightKg &&
				(x.reps ?? x.targetReps) === ramp[i].reps,
		)
	);
}

/**
 * Work an entry's warm-ups out again for its current first working weight, while none of them
 * has been done or typed into. Sets are updated in place where they can be (one row each in
 * the write queue); a longer or shorter ramp adds or deletes sets at the start.
 *
 * A lift the plan flags for warm-ups that has none (it started with no working weight, or only
 * the empty bar, so the ramp was empty) gets its ramp here once a weight is entered, while none
 * of its sets is done. Never after the lifter deleted its warm-ups by hand (`warmup` false).
 */
export function refreshWarmups(
	s: ActiveSession,
	ctx: WarmupCtx,
	entryId: string,
	now: number,
): Step {
	const none = { state: s, changes: [] };
	const entry = s.entries.find((e) => e.id === entryId);
	if (!entry || entry.progression === "health" || entry.warmup === false)
		return none;
	const all = setsOf(s, entryId);
	const warm = all.filter((x) => x.setType === "warmup");
	if (warm.length === 0) {
		if (
			entry.warmup !== true ||
			!ctx.settings.warmups ||
			all.some((x) => x.completedAt != null)
		)
			return none;
	} else if (!warm.every(untouched)) return none;
	const first = firstWorkingOf(s, entryId);
	const weightKg = first?.weightKg ?? first?.targetWeightKg;
	const reps = first?.reps ?? first?.targetReps;
	if (weightKg == null || reps == null) return none;
	const plan = warmupFor(
		ctx,
		s,
		entry,
		{ weightKg, reps },
		ctx.recentE1rms[entry.exerciseId]?.at(-1) ?? null,
	);
	if (!plan) return none;
	const ramp = plan.sets;
	if (hasWarmups(s, entryId, ramp)) return none;
	const stamp = (x: SetRow) => Math.max(now, x.updatedAt + 1);
	const kept = warm.slice(0, ramp.length).map((x, i) =>
		x.targetWeightKg === ramp[i].weightKg && x.targetReps === ramp[i].reps
			? x
			: {
					...x,
					targetWeightKg: ramp[i].weightKg,
					targetReps: ramp[i].reps,
					updatedAt: stamp(x),
				},
	);
	const removed = warm
		.slice(ramp.length)
		.map((x) => ({ ...x, deletedAt: now, updatedAt: stamp(x) }));
	const created = ramp
		.slice(warm.length)
		.map((w, i) => newSet(entry, warm.length + i, w, now, "warmup"));
	const changed: SetRow[] = [...removed];
	const rows: SetRow[] = [];
	const order = [
		...kept,
		...created,
		...all.filter((x) => x.setType !== "warmup"),
	];
	for (const [position, x] of order.entries()) {
		const row =
			x.position === position ? x : { ...x, position, updatedAt: stamp(x) };
		rows.push(row);
		const before = all.find((y) => y.id === x.id);
		if (row !== before) changed.push(row);
	}
	const others = s.sets.filter((x) => x.sessionExerciseId !== entryId);
	return {
		state: { ...s, sets: [...others, ...rows] },
		changes: changed.map((row) => ({ kind: "set" as const, row })),
	};
}

/**
 * Edit a set from the logger. A new weight on the first working set also refreshes the
 * exercise's warm-ups while none of them has been started (src/lib/workout.ts refreshWarmups);
 * a weight that looks like a slip or is still being typed leaves them alone.
 */
export function editSet(
	s: ActiveSession,
	ctx: WarmupCtx,
	setId: string,
	patch: Parameters<typeof updateSet>[2],
	now: number,
): Step {
	const step = updateSet(s, setId, patch, now);
	const cur = s.sets.find((x) => x.id === setId);
	if (
		!cur ||
		!("weightKg" in patch) ||
		cur.setType === "warmup" ||
		firstWorkingOf(s, cur.sessionExerciseId)?.id !== setId ||
		warmupSlip(ctx, cur, patch.weightKg ?? null)
	)
		return step;
	const refreshed = refreshWarmups(step.state, ctx, cur.sessionExerciseId, now);
	return {
		state: refreshed.state,
		changes: [...step.changes, ...refreshed.changes],
	};
}

/**
 * The exercise that shows the general warm-up note ("5 minutes of easy cardio…"): the first one
 * with warm-up sets, until anything in the workout is done.
 */
export function generalWarmupEntry(s: ActiveSession): string | null {
	if (s.sets.some((x) => x.completedAt != null)) return null;
	const ids = new Set(
		s.sets
			.filter((x) => x.setType === "warmup")
			.map((x) => x.sessionExerciseId),
	);
	return (
		[...s.entries]
			.sort((a, b) => a.position - b.position)
			.find((e) => ids.has(e.id))?.id ?? null
	);
}

/**
 * Edit a set. A new weight also becomes the ghost of the later sets of that exercise that are
 * not done and have no weight typed, unless they were planned at a different load (back-off
 * sets). Health & energy entries keep their planned loads.
 */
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
	const row = { ...cur, ...patch, updatedAt: Math.max(now, cur.updatedAt + 1) };
	const state = replaceSet(s, row);
	const changes: Change[] = [{ kind: "set", row }];
	// A warm-up made into another set type by hand: like deleting it (deleteSet).
	if (cur.setType === "warmup" && row.setType !== "warmup")
		return withWarmupFlag(
			{ state, changes },
			cur.sessionExerciseId,
			false,
			now,
		);
	return { state, changes };
}

/** A ghost weight that was only a starting point: none, or the lightest load (no history). */
const placeholder = (x: SetRow) =>
	x.targetWeightKg == null || x.targetSource === "lightest";

/**
 * The ghost a set shows and is completed with (toggleComplete). A working set that isn't done
 * and has nothing typed follows the latest working set above it that is done or has a weight
 * typed, like Hevy or Strong: its weight, and its reps too when every working set of the
 * exercise was planned for the same reps. A typed weight that looks like a slip or is still
 * being typed (typo(), unless the ghost was only a placeholder) isn't followed until done.
 *
 * Display only: the stored target stays what the plan said. The engine compares done sets with
 * it (src/engine/progression.ts raisedByHand, exposureSetRir), so a load raised by hand still
 * reads as raised on every set, a set done at the planned load after a lighter first set doesn't
 * read as raised, and fewer reps than planned never read as the target met. It also keeps the
 * write queue to the one set typed into. Warm-ups, drop sets, back-off sets planned at another
 * load, timed sets and Health & energy entries keep their own ghost.
 */
export function ghostOf(
	entry: Pick<EntryRow, "progression"> | undefined,
	sets: readonly SetRow[],
	set: SetRow,
): Pick<SetRow, "targetWeightKg" | "targetReps" | "targetSource"> {
	const own = {
		targetWeightKg: set.targetWeightKg,
		targetReps: set.targetReps,
		targetSource: set.targetSource,
	};
	const straight = (x: SetRow) =>
		x.setType !== "warmup" &&
		x.setType !== "drop" &&
		x.targetSeconds == null &&
		x.seconds == null;
	if (
		entry?.progression === "health" ||
		set.completedAt != null ||
		!straight(set)
	)
		return own;
	const above = sets
		.filter(
			(x) =>
				x.sessionExerciseId === set.sessionExerciseId &&
				x.position < set.position &&
				straight(x) &&
				(x.completedAt != null || x.weightKg != null || x.reps != null),
		)
		.sort((a, b) => a.position - b.position)
		.at(-1);
	if (!above) return own;
	const out = { ...own };
	const settled =
		above.completedAt != null ||
		placeholder(above) ||
		!typo(above.weightKg, above.targetWeightKg);
	if (
		set.weightKg == null &&
		above.weightKg != null &&
		settled &&
		// Back-off sets planned at another load keep it.
		(set.targetWeightKg == null ||
			above.targetWeightKg == null ||
			set.targetWeightKg === above.targetWeightKg ||
			placeholder(above)) &&
		above.weightKg !== set.targetWeightKg
	) {
		out.targetWeightKg = above.weightKg;
		out.targetSource = "previous";
	}
	const sameReps = sets
		.filter((x) => x.sessionExerciseId === set.sessionExerciseId && straight(x))
		.every((x) => x.targetReps === set.targetReps);
	if (set.reps == null && above.reps != null && sameReps)
		out.targetReps = above.reps;
	return out;
}

/**
 * A typed first working weight the warm-ups shouldn't follow: far from the set's ghost (typo()),
 * unless that ghost was only a placeholder, none or the lightest load the equipment makes (a
 * lift with no history and no estimate starts at the empty bar). Then any weight is plausible,
 * and a number still being typed ("6" on the way to "60") is below the bar, so its ramp is
 * empty, or is worked out again on the next keystroke.
 */
function warmupSlip(
	ctx: WarmupCtx,
	cur: SetRow,
	typed: number | null,
): boolean {
	const ghost = cur.targetWeightKg;
	const loadType = ctx.exercises.get(cur.exerciseId)?.loadType ?? "other";
	if (ghost == null || ghost <= minLoad(loadType, ctx.settings)) return false;
	return typo(typed, ghost);
}

/**
 * A typed weight far from the set's own ghost (over 1.5× or under half) is likely a slip or a
 * number still being typed: it stays on this set and is not carried down.
 */
function typo(typed: number | null, ghost: number | null): boolean {
	if (typed == null || ghost == null || !(ghost > 0)) return false;
	return typed > ghost * 1.5 || typed < ghost * 0.5;
}

const parseSourceRaw = (v: string | null | undefined): GhostSource | null => {
	const p = parseSource(v);
	if (!p) return null;
	return p.kind === "estimate" ? `estimate:${p.fromId}` : p.kind;
};

/**
 * One tap: done, with the ghost values when nothing was typed. Tapping again undoes it.
 * `bodyweight`: the entry is logged in "bw" mode (setModeOf), so no weight means bodyweight
 * alone and stays empty instead of 0 kg.
 */
export function toggleComplete(
	s: ActiveSession,
	setId: string,
	now: number,
	bodyweight = false,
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
	const ghost = ghostOf(
		s.entries.find((e) => e.id === cur.sessionExerciseId),
		s.sets,
		cur,
	);
	const weightKg = cur.weightKg ?? ghost.targetWeightKg;
	// Holds and carries are timed: seconds instead of reps.
	const timed = cur.targetSeconds != null || cur.seconds != null;
	const reps = timed ? cur.reps : (cur.reps ?? ghost.targetReps);
	const seconds = timed ? (cur.seconds ?? cur.targetSeconds ?? null) : null;
	if (reps == null && seconds == null)
		return { state: s, changes: [], completed: false };
	const row = {
		...cur,
		// Timed sets keep no load unless one was planned or typed (a loaded carry), and
		// bodyweight sets none unless weight was added.
		weightKg: weightKg ?? (timed || bodyweight ? null : 0),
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

/** Delete a set. Deleting a warm-up by hand stops the entry's warm-ups being managed for it. */
export function deleteSet(s: ActiveSession, setId: string, now: number): Step {
	const cur = s.sets.find((x) => x.id === setId);
	if (!cur) return { state: s, changes: [] };
	const step: Step = {
		state: { ...s, sets: s.sets.filter((x) => x.id !== setId) },
		changes: [
			{
				kind: "set",
				row: {
					...cur,
					deletedAt: now,
					updatedAt: Math.max(now, cur.updatedAt + 1),
				},
			},
		],
	};
	return cur.setType === "warmup"
		? withWarmupFlag(step, cur.sessionExerciseId, false, now)
		: step;
}

/**
 * One-tap effort for a whole exercise, as reps in reserve: Easy (4+ left), Good (2–3, read as
 * 2.5), Hard (1), Max (0). Plain words for the strength logger; the RPE/RIR scale stays in the
 * set menu.
 */
export const QUICK_EFFORT = [
	{ key: "easy", rir: 4 },
	{ key: "good", rir: 2.5 },
	{ key: "hard", rir: 1 },
	{ key: "max", rir: 0 },
] as const;
export type QuickEffortKey = (typeof QUICK_EFFORT)[number]["key"];

/** Who is logging, for the effort UI: the Health & energy goal, and plain words or detailed. */
export type EffortUser = { healthGoal: boolean; plain: boolean };

export const effortUserOf = (
	boot: Pick<Bootstrap, "goal" | "health">,
): EffortUser => ({
	healthGoal: boot.goal === "health",
	plain: !boot.health?.profile.detailed,
});

/**
 * Whether an entry shows the RPE/RIR scale (set menu, set labels, the "RIR?" hint). Not in plain
 * words on the Health & energy goal: that covers her planned entries and also exercises she adds
 * or swaps in, which get a strength mode (or none) but are still logged by her.
 */
export const showsEffortScale = (
	entry: Pick<EntryRow, "progression">,
	user: EffortUser,
) => !(user.plain && (user.healthGoal || entry.progression === "health"));

/**
 * The one-tap quick rating: strength goal and strength entries only. The Health & energy goal
 * keeps its per-exercise effort chips and never gets an RIR row.
 */
export const canQuickRate = (
	entry: Pick<EntryRow, "progression">,
	user: EffortUser,
) =>
	!user.healthGoal &&
	entry.progression !== "health" &&
	entry.progression !== "timed";

/**
 * The effort UI an exercise gets, from one place: the RPE/RIR scale (set menu, the label under
 * the set number, the "RIR?" hint) and the one-tap quick rating. Timed exercises (holds and
 * carries, src/engine/timed.ts isTimedEntry) get neither, wherever they are shown; a rating
 * stored on a timed set anyway is never shown or used.
 */
export function effortUiOf(
	entry: Pick<EntryRow, "progression">,
	sets: readonly SetRow[],
	exercise: ExerciseSummary | undefined,
	user: EffortUser,
): { scale: boolean; quick: boolean } {
	if (isTimedEntry(sets, exercise, entry))
		return { scale: false, quick: false };
	return {
		scale: showsEffortScale(entry, user),
		quick: canQuickRate(entry, user),
	};
}

/** Done working sets of an entry with no effort rating yet (warm-ups never count). */
export function unratedDone(s: ActiveSession, entryId: string): SetRow[] {
	return setsOf(s, entryId).filter(
		(x) =>
			!isTimedSet(x) &&
			x.setType !== "warmup" &&
			x.completedAt != null &&
			x.rir == null &&
			x.rpe == null,
	);
}

/**
 * Rate an exercise in one tap: the RIR goes on its done working sets that have no rating yet,
 * and, after an earlier tap (`last`, its RIR), on the sets that still carry exactly that quick
 * value, so a second tap corrects the first and also covers sets ticked since. A rating set by
 * hand (any RPE, or another RIR) and warm-ups are never touched.
 */
export function rateEntry(
	s: ActiveSession,
	entryId: string,
	rir: number,
	now: number,
	last: number | null = null,
): Step {
	const entry = s.entries.find((e) => e.id === entryId);
	if (!entry || entry.progression === "health" || entry.progression === "timed")
		return { state: s, changes: [] };
	// Holds and carries are never rated (effortUiOf).
	const targets = setsOf(s, entryId).filter(
		(x) =>
			!isTimedSet(x) &&
			x.setType !== "warmup" &&
			x.completedAt != null &&
			x.rpe == null &&
			(x.rir == null || (last != null && x.rir === last)),
	);
	let state = s;
	const changes: Change[] = [];
	for (const x of targets) {
		if (x.rir === rir) continue;
		const row = { ...x, rir, updatedAt: Math.max(now, x.updatedAt + 1) };
		state = replaceSet(state, row);
		changes.push({ kind: "set", row });
	}
	return { state, changes };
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
/**
 * The harder version she confirmed, in the logger: the entry becomes the slot's new exercise
 * as planned (sets still to do, ghost reps, band and load), keeping its slot so what she logs
 * counts for that movement. Done sets stay on the old entry.
 */
export function swapPlanned(
	s: ActiveSession,
	entryId: string,
	p: PlannedExercise,
	now: number,
): Step {
	const old = s.entries.find((e) => e.id === entryId);
	if (!old) return { state: s, changes: [] };
	const oldSets = setsOf(s, entryId);
	const done = oldSets.filter((x) => x.completedAt != null);
	const todo = oldSets.filter(
		(x) => x.completedAt == null && x.setType !== "warmup",
	);
	const sets = Math.max(1, todo.length);
	const entry: EntryRow = {
		...newEntry(
			s.session.id,
			p.exerciseId,
			old.position + 1,
			{
				sets,
				repMin: p.timed ? null : p.repMin,
				repMax: p.timed ? null : p.repMax,
				targetRir: p.targetRir,
				targetLoadKg: p.loadKg,
				restSeconds: old.restSeconds,
				supersetGroup: old.supersetGroup,
			} as Partial<RoutineExerciseDto>,
			now,
		),
		replacedExerciseId: old.exerciseId,
		progression: "health",
		targetReason: p.reason,
		slot: old.slot ?? p.slot,
		effort: null,
	};
	const created = Array.from({ length: sets }, (_, j) => ({
		...newSet(
			entry,
			j,
			{ weightKg: p.loadKg, reps: p.timed ? null : p.target },
			now,
		),
		band: p.band,
		seconds: null,
		targetSeconds: p.timed ? p.target : null,
	}));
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
	// A hold swapped in (a plank for a cable crunch) is timed, whatever the old entry planned.
	const timed = isTimedIn(ctx, exerciseId)
		? timedSets(ctx, exerciseId, plan.sets)
		: null;
	const planned = timed ? null : plannedSets(ctx, exerciseId, plan);
	const base: EntryRow = {
		...newEntry(
			s.session.id,
			exerciseId,
			old.position + 1,
			old,
			now,
			planned?.prescription,
		),
		supersetGroup: old.supersetGroup,
		replacedExerciseId: old.exerciseId,
		targetLoadKg: null,
		...(sameGymSlot(old, exerciseId)
			? { progression: "health" as const, slot: old.slot, targetReason: null }
			: {}),
	};
	const entry = timed ? timedEntry(base, timed.text) : base;
	const created = (timed?.sets ?? planned?.sets ?? []).map((g, i) =>
		newSet(entry, i, g, now),
	);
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

/** Another version of the same gym movement: it stays in its slot, so what she lifts counts. */
const sameGymSlot = (old: EntryRow, exerciseId: string) => {
	const [pattern, level] = (old.slot ?? "").split("@");
	return (
		old.progression === "health" &&
		level === "gym" &&
		(LADDERS[pattern as Pattern]?.gym ?? []).some((r) => r.ex === exerciseId)
	);
};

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

/**
 * A workout from an earlier day with nothing done, typed or noted in it. It holds no record, only
 * an old plan, so it shouldn't stand in the way of today's. `server`: the server's copy of the
 * same workout, which another device may have logged in.
 */
export function neverBegun(
	s: ActiveSession | null,
	server: ActiveSession | null | undefined,
	now: number,
): boolean {
	if (!s) return false;
	const day = (ms: number) => new Date(ms).toDateString();
	return (
		s.session.startedAt < now &&
		day(s.session.startedAt) !== day(now) &&
		!begunWorkout(s) &&
		!(server?.session.id === s.session.id && begunWorkout(server))
	);
}

/**
 * What to do with this device's old workout when she starts today's. `server`: the workout the
 * server has open, asked just now; undefined when it couldn't be asked. Only when the server has
 * the same one open, and nobody began it there either, is it deleted; otherwise this device just
 * forgets it. `open`: a workout begun on another device, which goes on instead of a new one.
 */
export function letGo(
	s: ActiveSession | null,
	server: ActiveSession | null | undefined,
	now: number,
): "keep" | "discard" | { open: ActiveSession | null } {
	if (!neverBegun(s, null, now)) return "keep";
	if (!server) return { open: null };
	if (!neverBegun(server, null, now)) return { open: server };
	return server.session.id === s?.session.id ? "discard" : { open: null };
}

/** `auto`: the app lets go of a workout nobody began, she didn't ask for it. */
export function discardSession(
	s: ActiveSession,
	now: number,
	auto = false,
): Step {
	const session: SessionRow = {
		...touchSession(s, now),
		deletedAt: now,
		autoDiscarded: auto,
	};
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
			sets: sets.map(({ setType, weightKg, reps, rpe, rir, seconds }) => ({
				setType,
				weightKg,
				reps,
				rpe,
				rir,
				...(seconds != null ? { seconds } : {}),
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
	// An extra workout ticks off its extra, never the planned session it was started from.
	const extra = extraOf(s.session.planItem);
	const programme = boot.programme && {
		...boot.programme,
		sessions: boot.programme.sessions.map((p) =>
			p.id === s.session.routineId && extra == null
				? { ...p, doneSessionId: s.session.id, doneOn }
				: p,
		),
		extras: boot.programme.extras?.map((x) =>
			x.id === extra ? { ...x, doneSessionId: s.session.id } : x,
		),
		recent: [
			...(boot.programme.recent ?? []).filter((r) => r.id !== s.session.id),
			{
				id: s.session.id,
				title: s.session.title,
				date: doneOn,
				minutes: Math.round(
					workoutMs({ ...s.session, lastSetAt: lastSetAt(working) }) / 60_000,
				),
				sets: working.length,
				exercises: new Set(working.map((x) => x.exerciseId)).size,
				...(extra != null ? { extra: true } : {}),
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
 * reports band load types to someone with the Health & energy plan or bands. Bodyweight work is
 * reps only in a Health & energy entry; anywhere else it is "bw": the kg is weight added (dips
 * with a belt), left empty for bodyweight alone.
 */
export function setModeOf(
	sets: SetRow[],
	exercise: ExerciseSummary | undefined,
	health: boolean,
): SetMode {
	if (isTimedEntry(sets, exercise)) return "time";
	if (exercise?.loadType === "band" || sets.some((s) => s.band != null))
		return "band";
	if (isBodyweightLoad(exercise)) return health ? "reps" : "bw";
	return "kg";
}
