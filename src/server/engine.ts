// Server side of the adaptive engine: replays logged history into lift states and evaluates the
// deload, plateau and volume rules (src/engine/*) for the bootstrap, the screens and the coach.
import {
	asc,
	desc,
	eq,
	gt,
	gte,
	isNotNull,
	isNull,
	lt,
	lte,
} from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	coachDrafts,
	painFlags,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { type Group, MAIN_LIFT_EXERCISE } from "#/engine/comeback.ts";
import { deloadCheck } from "#/engine/fatigue.ts";
import { groupOf } from "#/engine/groups.ts";
import { plateauFixes } from "#/engine/plateau.ts";
import { e1rmPoints, type LiftState, working } from "#/engine/progression.ts";
import { readinessLevel } from "#/engine/readiness.ts";
import type { Region } from "#/engine/red-flags.ts";
import { isTimedSet } from "#/engine/timed.ts";
import { isFalling, isFlat, liftTrend, plateauCheck } from "#/engine/trend.ts";
import type { ExerciseInfo } from "#/engine/validate.ts";
import {
	type CountedSet,
	directSetsByGroup,
	type GroupSignals,
	type HeatLevel,
	hardSetsByGroup,
	heatLevel,
	isHardSet,
	type MuscleMap,
} from "#/engine/volume.ts";
import type {
	CheckinDto,
	EngineDto,
	PainFlagDto,
	PlateauDto,
	ProgrammeDto,
} from "#/lib/api-types.ts";
import { exposureOf, foldExposure } from "#/lib/lift-state.ts";
import type { SetType } from "#/lib/sync-ops.ts";
import { coachEnabled } from "./coach/client.ts";
import { mine, mineAnd } from "./context.ts";
import { listExercises } from "./exercises.ts";
import type { Config } from "./programme.ts";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

/** Every finished session's exposures (up to `until`), folded per exercise (oldest first). */
export function liftStates(
	until = Number.MAX_SAFE_INTEGER,
): Record<string, LiftState> {
	const rows = db
		.select({
			entryId: sessionExercises.id,
			exerciseId: sessionExercises.exerciseId,
			sessionId: sessionExercises.sessionId,
			targetSets: sessionExercises.targetSets,
			targetRepMin: sessionExercises.targetRepMin,
			targetRepMax: sessionExercises.targetRepMax,
			targetRir: sessionExercises.targetRir,
			progression: sessionExercises.progression,
			startedAt: sessions.startedAt,
			setType: setLogs.setType,
			weightKg: setLogs.weightKg,
			reps: setLogs.reps,
			seconds: setLogs.seconds,
			targetSeconds: setLogs.targetSeconds,
			rpe: setLogs.rpe,
			rir: setLogs.rir,
			targetReps: setLogs.targetReps,
			targetWeightKg: setLogs.targetWeightKg,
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
				isNotNull(setLogs.completedAt),
				isNull(setLogs.deletedAt),
				isNull(sessionExercises.deletedAt),
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				lte(sessions.startedAt, until),
			),
		)
		.orderBy(
			asc(sessions.startedAt),
			asc(sessionExercises.position),
			asc(setLogs.position),
		)
		.all();
	const byEntry = new Map<string, typeof rows>();
	for (const r of rows)
		byEntry.set(r.entryId, [...(byEntry.get(r.entryId) ?? []), r]);
	let states: Record<string, LiftState> = {};
	for (const sets of byEntry.values()) {
		const e = sets[0];
		states = foldExposure(
			states,
			e.exerciseId,
			exposureOf(
				e,
				e.startedAt,
				sets.map((s) => ({ ...s, setType: s.setType as SetType })),
			),
		);
	}
	return states;
}

export function recentCheckins(now = Date.now(), days = 28): CheckinDto[] {
	return db
		.select({
			at: sessions.startedAt,
			sleep: sessions.readinessSleep,
			soreness: sessions.readinessSoreness,
			stress: sessions.readinessStress,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.readinessSleep),
				gt(sessions.startedAt, now - days * DAY),
			),
		)
		.orderBy(asc(sessions.startedAt))
		.all()
		.filter((c) => c.soreness != null && c.stress != null) as CheckinDto[];
}

export function activePainFlags(now = Date.now()): PainFlagDto[] {
	return db
		.select()
		.from(painFlags)
		.where(
			mineAnd(
				painFlags,
				isNull(painFlags.clearedAt),
				gt(painFlags.expiresAt, now),
			),
		)
		.orderBy(desc(painFlags.createdAt))
		.all()
		.map((f) => ({
			id: f.id,
			region: f.region as Region,
			level: f.level as "red" | "amber",
			createdAt: f.createdAt,
			expiresAt: f.expiresAt ?? 0,
		}));
}

export function exerciseInfos(): Map<
	string,
	ExerciseInfo & { group: Group | null; timed: boolean }
> {
	return new Map(
		listExercises().map((e) => [
			e.id,
			{
				id: e.id,
				name: e.name,
				primary: e.primary,
				secondary: e.secondary,
				mechanic: e.mechanic,
				archived: e.archived,
				loadType: e.loadType,
				category: e.category,
				timed: e.timed === true,
				group: groupOf(e.primary),
			},
		]),
	);
}

export const muscleMap =
	(infos: Map<string, ExerciseInfo>): MuscleMap =>
	(id) => {
		const e = infos.get(id);
		return e ? { primary: e.primary, secondary: e.secondary } : undefined;
	};

/** Readiness levels of the check-ins in the last 7 days, each against its own 28-day baseline. */
export function recentReadiness(checkins: readonly CheckinDto[], now: number) {
	return checkins
		.filter((c) => c.at > now - WEEK)
		.map(
			(c) =>
				readinessLevel(
					c,
					checkins.filter((e) => e.at < c.at && e.at > c.at - 28 * DAY),
				).level,
		);
}

function lastDeloadAt(
	states: Record<string, LiftState>,
	config: Config | null,
): number | null {
	let at: number | null = null;
	for (const s of Object.values(states))
		for (const e of s.exposures)
			if (e.mode === "deload") at = Math.max(at ?? 0, e.at);
	for (const d of config?.reactiveDeloads ?? []) at = Math.max(at ?? 0, d.at);
	return at;
}

export function weeksSinceDeload(
	states: Record<string, LiftState>,
	config: Config | null,
	now: number,
): number | null {
	const at = lastDeloadAt(states, config);
	return at == null ? null : (now - at) / WEEK;
}

/** Done ÷ planned working sets in the last 6 weeks for one exercise (null = no plan data). */
function adherence(state: LiftState, now: number): number | null {
	let planned = 0;
	let done = 0;
	for (const e of state.exposures) {
		if (e.at <= now - 6 * WEEK || e.targetSets == null) continue;
		planned += e.targetSets;
		done += Math.min(e.targetSets, working(e).length);
	}
	return planned > 0 ? done / planned : null;
}

/** Everything the Today screen and the coach need from the engine. */
export function engineState(input: {
	now?: number;
	states: Record<string, LiftState>;
	programme: ProgrammeDto | null;
	config: Config | null;
	infos?: Map<string, ExerciseInfo & { group: Group | null }>;
}): EngineDto {
	const now = input.now ?? Date.now();
	const { states, programme, config } = input;
	const infos = input.infos ?? exerciseInfos();
	// Asked about an earlier moment, later check-ins don't count.
	const checkins = recentCheckins(now).filter(
		(c) => input.now == null || c.at <= input.now,
	);
	const week = programme?.weeks.find((w) => w.week === programme.currentWeek);
	const since = weeksSinceDeload(states, config, now);
	const check = deloadCheck({
		now,
		states,
		mainLifts: Object.values(MAIN_LIFT_EXERCISE),
		readiness: recentReadiness(checkins, now),
		deloadThisWeek: week?.phase === "deload" || Boolean(week?.reactiveDeload),
		rampIn: week?.phase === "ramp_in",
		weeksSinceDeload: since,
	});
	const dismissed =
		config?.deloadDismissedAt != null && config.deloadDismissedAt > now - WEEK;

	const remaining = (programme?.sessions ?? []).filter((s) => !s.doneSessionId);
	const items = new Map<
		string,
		(typeof remaining)[number]["exercises"][number]
	>();
	for (const s of remaining)
		for (const e of s.exercises)
			if (
				(e.role === "main" || e.role === "secondary") &&
				!items.has(e.exerciseId)
			)
				items.set(e.exerciseId, e);
	const plateaus: PlateauDto[] = [];
	// No plateau fixes during the ramp-in: loads are held back on purpose there.
	if (week?.phase !== "ramp_in")
		for (const [id, item] of items) {
			const state = states[id];
			if (!state) continue;
			const res = plateauCheck({
				points: e1rmPoints(state),
				now,
				deloadAts: state.exposures
					.filter((e) => e.mode === "deload")
					.map((e) => e.at),
				adherence: adherence(state, now),
			});
			if (!res.plateau) continue;
			const info = infos.get(id);
			const group = info?.group ?? null;
			plateaus.push({
				exerciseId: id,
				current: res.trend.current,
				slopePctWk: res.trend.slopePctWk,
				spanWeeks: res.trend.spanWeeks,
				fixes: plateauFixes({
					exerciseId: id,
					item,
					isolation: info?.mechanic === "isolation",
					group,
					groupSets: group ? (programme?.targets?.[group] ?? null) : null,
					weeksSinceDeload: since,
					available: (v) => Boolean(infos.get(v) && !infos.get(v)?.archived),
				}),
			});
		}
	const pending = db
		.select({ id: coachDrafts.id })
		.from(coachDrafts)
		.where(mineAnd(coachDrafts, eq(coachDrafts.status, "pending")))
		.all().length;
	return {
		deload: { ...check, dismissed },
		plateaus,
		checkins,
		painFlags: activePainFlags(now),
		coach: { enabled: coachEnabled(), pendingDrafts: pending },
	};
}

/** Reps in reserve for the volume count: any effort stored on a hold or carry is ignored. */
export const volumeRir = (s: {
	rir: number | null;
	rpe: number | null;
	seconds: number | null;
	targetSeconds: number | null;
}): number | null =>
	isTimedSet(s) ? null : (s.rir ?? (s.rpe != null ? 10 - s.rpe : null));

export type VolumeRow = {
	group: Group;
	/** Hard sets that train the group directly, the unit the target is in. */
	done: number;
	target: number;
	level: HeatLevel;
};

const VOLUME_GROUPS: readonly Group[] = [
	"chest",
	"back",
	"shoulders",
	"quads",
	"hamstrings",
	"glutes",
	"biceps",
	"triceps",
	"calves",
	"abs",
];

/** Working sets done between `from` and `to`, with their effort. */
function setsBetween(from: number, to: number): CountedSet[] {
	return db
		.select({
			exerciseId: setLogs.exerciseId,
			setType: setLogs.setType,
			rpe: setLogs.rpe,
			rir: setLogs.rir,
			seconds: setLogs.seconds,
			targetSeconds: setLogs.targetSeconds,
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
				isNotNull(setLogs.completedAt),
				isNull(setLogs.deletedAt),
				isNull(sessionExercises.deletedAt),
				isNull(sessions.deletedAt),
				gte(sessions.startedAt, from),
				lt(sessions.startedAt, to),
			),
		)
		.all()
		.filter((s) => s.setType !== "warmup")
		.map((s) => ({
			exerciseId: s.exerciseId,
			setType: s.setType,
			rir: volumeRir(s),
		}));
}

/** Hard sets per group between `from` and `to` against the week's targets, both direct sets. */
export function weeklyVolume(
	from: number,
	to: number,
	targets: Record<string, number> | null,
	infos = exerciseInfos(),
): VolumeRow[] {
	const groups = directSetsByGroup(
		setsBetween(from, to)
			.filter(isHardSet)
			.map((s) => ({ exerciseId: s.exerciseId, sets: 1 })),
		muscleMap(infos),
	);
	return VOLUME_GROUPS.map((group) => {
		const done = groups[group] ?? 0;
		const target = targets?.[group] ?? 0;
		return { group, done, target, level: heatLevel(done, target) };
	});
}

/** Lifting load per group between `from` and `to`: hard sets, helping muscles counted half. */
export const volumeLoad = (from: number, to: number, infos = exerciseInfos()) =>
	hardSetsByGroup(setsBetween(from, to), muscleMap(infos));

/** Per-group signals over a block, for the next block's volume targets (§8.2). */
export function groupSignals(
	since: number,
	states: Record<string, LiftState>,
	infos = exerciseInfos(),
	now = Date.now(),
): Partial<Record<Group, GroupSignals>> {
	const fb = db
		.select({ f: sessions.muscleFeedback })
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				gt(sessions.startedAt, since),
				isNotNull(sessions.muscleFeedback),
			),
		)
		.all();
	const out: Partial<Record<Group, GroupSignals>> = {};
	const get = (g: Group) => {
		out[g] ??= {
			soreness: null,
			pump: null,
			plateaued: 0,
			regressed: 0,
			missedReps: 0,
		};
		return out[g] as GroupSignals;
	};
	const avg: Record<string, { s: number[]; p: number[] }> = {};
	for (const { f } of fb)
		for (const [g, v] of Object.entries(f ?? {})) {
			avg[g] ??= { s: [], p: [] };
			if (v.soreness != null) avg[g].s.push(v.soreness);
			if (v.pump != null) avg[g].p.push(v.pump);
		}
	const mean = (xs: number[]) =>
		xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
	for (const [g, v] of Object.entries(avg)) {
		const s = get(g as Group);
		s.soreness = mean(v.s);
		s.pump = mean(v.p);
	}
	for (const [id, state] of Object.entries(states)) {
		const g = infos.get(id)?.group;
		if (!g || !state.exposures.some((e) => e.at > since)) continue;
		const points = e1rmPoints(state);
		const s = get(g);
		if (isFalling(points, now)) s.regressed++;
		else if (isFlat(liftTrend(points, now))) s.plateaued++;
		const last = state.exposures.at(-1);
		if (
			last &&
			working(last).some(
				(x) => x.targetReps != null && x.reps != null && x.reps < x.targetReps,
			)
		)
			s.missedReps++;
	}
	return out;
}
