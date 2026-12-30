// Statistics (GET /api/stats): what was done in a period, worked out from the workouts on every
// read, so an edit or a delete simply changes the answer. Only finished workouts and completed
// working sets count (countedSets), days and weeks follow the clock each workout was done by,
// like the weekly review. The rules for periods, comparisons and insights are in
// src/engine/stats.ts; the Health & energy goal gets its own reply without any loads.
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lte,
	max,
	ne,
	notExists,
	sql,
} from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	activities,
	exercises,
	personalRecords,
	runs,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import {
	type Group,
	MAIN_LIFT_EXERCISE,
	MAIN_LIFTS,
	type Phase,
} from "#/engine/comeback.ts";
import { lastSetAt, workoutMs } from "#/engine/duration.ts";
import { e1rmOfSet, rirOf, round1 } from "#/engine/e1rm.ts";
import { groupOf, groupWeights } from "#/engine/groups.ts";
import { PR_PRIORITY, type PrKind } from "#/engine/records.ts";
import { regionCoversGroup } from "#/engine/red-flags.ts";
import { DAY_MS, isoOf, localDay, weekOf } from "#/engine/run/days.ts";
import { isBodyweightLoad } from "#/engine/settings.ts";
import {
	COMPARE_MIN_WEEKS,
	type DayRange,
	insights,
	type LiftPoint,
	liftTrend,
	type Period,
	periodRange,
	planMetRun,
	rangeBefore,
	weekStreak,
} from "#/engine/stats.ts";
import { isTimedSet, tonnageOf } from "#/engine/timed.ts";
import { boundsOf, directSetsByGroup, isHardSet } from "#/engine/volume.ts";
import type {
	ExerciseSummary,
	HealthStats,
	StatsDay,
	StatsDto,
	StatsKind,
	StatsRecord,
	StatsTotals,
	StatsWeek,
	StrengthStats,
} from "#/lib/api-types.ts";
import { mine, mineAnd } from "./context.ts";
import { activePainFlags, volumeRir } from "./engine.ts";
import { listExercises } from "./exercises.ts";
import { goalOf } from "./goal.ts";
import {
	type PlannedWeekInfo,
	type ProgrammeHistory,
	programmeHistory,
} from "./programme.ts";
import { recordCounts, setCounts } from "./records.ts";
import { userTz } from "./run/runs.ts";
import { getUiPrefs } from "./settings.ts";

/** The heat map covers at most this many weeks; longer periods show the latest ones. */
const DAY_WEEKS = 52;
export const RECORDS_MAX = 50;
/** Small charts of lifts: the four main ones first, then the most trained. */
const LIFTS_MAX = 6;
/** Exercises listed behind a muscle group. */
const MUSCLE_EXERCISES_MAX = 8;
/** A push/pull or upper/lower split of fewer sets than this says nothing. */
export const BALANCE_MIN_SETS = 20;

/** Each workout and activity in whole minutes, so days, weeks and totals add up exactly. */
const minutesOf = (ms: number) => Math.max(0, Math.round(ms / 60_000));

type Workout = {
	id: string;
	title: string;
	startedAt: number;
	endedAt: number | null;
	/** Known once its sets are read (withTime). */
	minutes: number;
	routineId: string | null;
	planItem: string | null;
	day: number;
	week: number;
};

/** Every finished workout, oldest first, on the local day it was started. */
function workouts(tz: string, today: number): Workout[] {
	return db
		.select({
			id: sessions.id,
			title: sessions.title,
			startedAt: sessions.startedAt,
			endedAt: sessions.endedAt,
			tz: sessions.tz,
			routineId: sessions.routineId,
			planItem: sessions.planItem,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
			),
		)
		.orderBy(asc(sessions.startedAt))
		.all()
		.map(({ tz: z, ...s }) => {
			const day = localDay(s.startedAt, z || tz);
			return { ...s, minutes: 0, day, week: weekOf(day) };
		})
		.filter((w) => w.day <= today);
}

type WorkingSet = {
	sessionId: string;
	exerciseId: string;
	setType: string;
	weightKg: number | null;
	reps: number | null;
	rpe: number | null;
	rir: number | null;
	seconds: number | null;
	targetSeconds: number | null;
	completedAt: number | null;
	e1rmKg: number | null;
};

/**
 * The working sets of these workouts (their ids, so only their sets are read). Read as plain rows: years of
 * training are tens of thousands of sets, and mapping each column costs more than the query.
 */
function workingSets(list: readonly Workout[]): WorkingSet[] {
	if (list.length === 0) return [];
	const rows = db
		.select({
			sessionId: setLogs.sessionId,
			exerciseId: setLogs.exerciseId,
			setType: setLogs.setType,
			weightKg: setLogs.weightKg,
			reps: setLogs.reps,
			rpe: setLogs.rpe,
			rir: setLogs.rir,
			seconds: setLogs.seconds,
			targetSeconds: setLogs.targetSeconds,
			completedAt: setLogs.completedAt,
			e1rmKg: setLogs.e1rmKg,
		})
		.from(setLogs)
		.innerJoin(
			sessionExercises,
			eq(sessionExercises.id, setLogs.sessionExerciseId),
		)
		.innerJoin(sessions, eq(sessions.id, setLogs.sessionId))
		.where(
			and(
				setCounts(undefined, true),
				inArray(
					setLogs.sessionId,
					list.map((w) => w.id),
				),
				ne(setLogs.setType, "warmup"),
			),
		)
		.values() as [string, string, string, ...(number | null)[]][];
	return rows.map(
		([
			sessionId,
			exerciseId,
			setType,
			weightKg,
			reps,
			rpe,
			rir,
			s,
			target,
			completedAt,
			e1rmKg,
		]) => ({
			sessionId,
			exerciseId,
			setType,
			weightKg,
			reps,
			rpe,
			rir,
			seconds: s,
			targetSeconds: target,
			completedAt,
			e1rmKg,
		}),
	);
}

/** Fill in how long each workout took, by the same rule as everywhere (src/engine/duration.ts). */
function withTime(
	list: readonly Workout[],
	setsOf: (id: string) => readonly WorkingSet[],
): void {
	for (const w of list)
		w.minutes = minutesOf(
			workoutMs({ ...w, lastSetAt: lastSetAt(setsOf(w.id)) }),
		);
}

/** Workouts finished without a single working set. */
const emptyWorkouts = () =>
	new Set(
		db
			.select({ id: sessions.id })
			.from(sessions)
			.where(
				mineAnd(
					sessions,
					isNull(sessions.deletedAt),
					isNotNull(sessions.endedAt),
					notExists(
						db
							.select({ one: sql`1` })
							.from(setLogs)
							.innerJoin(
								sessionExercises,
								eq(sessionExercises.id, setLogs.sessionExerciseId),
							)
							.where(
								and(
									eq(setLogs.sessionId, sessions.id),
									isNotNull(setLogs.completedAt),
									isNull(setLogs.deletedAt),
									isNull(sessionExercises.deletedAt),
									ne(setLogs.setType, "warmup"),
								),
							),
					),
				),
			)
			.all()
			.map((r) => r.id),
	);

const inRange = (r: DayRange) => (x: { day: number }) =>
	x.day >= r.from && x.day <= r.to;

const pushTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
	const list = m.get(k);
	if (list) list.push(v);
	else m.set(k, [v]);
};
const addTo = <K>(m: Map<K, number>, k: K, n: number) =>
	m.set(k, (m.get(k) ?? 0) + n);

export function stats(period: Period, now = Date.now()): StatsDto {
	const { goal, health } = goalOf();
	return goal === "health"
		? healthStats(period, health?.tz ?? userTz(), now)
		: strengthStats(period, now);
}

// --- strength ---------------------------------------------------------------------------------

/**
 * The programme week most of these workouts came from, for the targets of a calendar week (the
 * two don't line up once a session shifts), and whether the week was planned light: at least
 * half its workouts in the ramp-in or a deload.
 */
function weekPlan(
	list: readonly Workout[],
	plan: ProgrammeHistory,
): { info: PlannedWeekInfo | null; light: Exclude<Phase, "build"> | null } {
	const infos = list.flatMap((w) => plan.planOf(w) ?? []);
	const key = (i: PlannedWeekInfo) => `${i.programmeId}:${i.week}`;
	const votes = new Map<string, number>();
	for (const i of infos) addTo(votes, key(i), 1);
	let info: PlannedWeekInfo | null = null;
	// The later programme week wins a tie.
	for (const i of infos)
		if (!info || (votes.get(key(i)) ?? 0) >= (votes.get(key(info)) ?? 0))
			info = i;
	const light = infos.filter((i) => i.phase !== "build");
	const deloads = light.filter((i) => i.phase === "deload").length;
	return {
		info,
		light:
			light.length > 0 && light.length * 2 >= list.length
				? deloads * 2 > light.length
					? "deload"
					: "ramp_in"
				: null,
	};
}

function strengthStats(period: Period, now: number): StrengthStats {
	const tz = userTz();
	const today = localDay(now, tz);
	const all = workouts(tz, today);
	const firstDay = all.length ? Math.min(...all.map((w) => w.day)) : null;
	const range = periodRange(period, today, firstDay ?? today);
	const earlier =
		firstDay == null ? null : rangeBefore(period, today, firstDay);
	const current = all.filter(inRange(range));
	const past = earlier ? all.filter(inRange(earlier)) : [];

	const sets = workingSets([...past, ...current]);
	const infos = new Map<string, ExerciseSummary>(
		sets.length
			? listExercises([...new Set(sets.map((s) => s.exerciseId))]).map((e) => [
					e.id,
					e,
				])
			: [],
	);
	const bySession = new Map<string, WorkingSet[]>();
	for (const s of sets) pushTo(bySession, s.sessionId, s);
	const setsOf = (id: string) => bySession.get(id) ?? [];
	withTime([...past, ...current], setsOf);
	const kgOf = (id: string) =>
		tonnageOf(setsOf(id), (s) => infos.get(s.exerciseId));

	const prs = recordCounts();
	const totals = (list: readonly Workout[]): StatsTotals => ({
		workouts: list.length,
		sets: list.reduce((n, w) => n + setsOf(w.id).length, 0),
		// Weights have at most two decimals; this only drops float noise.
		kg: Math.round(list.reduce((n, w) => n + kgOf(w.id), 0) * 100) / 100,
		minutes: list.reduce((n, w) => n + w.minutes, 0),
		records: list.reduce((n, w) => n + (prs.get(w.id) ?? 0), 0),
	});

	// Weeks, over the period and (for the light weeks in the comparison) the one before.
	const plan = programmeHistory(tz);
	const byWeek = new Map<number, Workout[]>();
	for (const w of [...past, ...current]) pushTo(byWeek, w.week, w);
	const plans = new Map(
		[...byWeek].map(([week, list]) => [week, weekPlan(list, plan)]),
	);
	const thisWeek = weekOf(today);
	const empty = emptyWorkouts();
	const doneOf = (list: readonly Workout[]) =>
		plan.doneOf(list.map((w) => ({ ...w, sets: empty.has(w.id) ? 0 : 1 })));
	const weeks: StatsWeek[] = [];
	const groupExercises = new Map<Group, Map<string, number>>();
	const hardTotals = new Map<string, number>();
	if (firstDay != null)
		for (let week = range.from; week <= thisWeek; week += 7) {
			const list = byWeek.get(week) ?? [];
			const p = plans.get(week);
			const hard = new Map<string, number>();
			for (const w of list)
				for (const s of setsOf(w.id))
					if (isHardSet({ setType: s.setType, rir: volumeRir(s) }))
						addTo(hard, s.exerciseId, 1);
			const groups = directSetsByGroup(
				[...hard].map(([exerciseId, n]) => ({ exerciseId, sets: n })),
				(id) => infos.get(id),
			);
			for (const [id, n] of hard) {
				addTo(hardTotals, id, n);
				const e = infos.get(id);
				if (!e) continue;
				// The same direct sets as the week's, so they add up to them.
				for (const [g, share] of groupWeights(e.primary, e.secondary)) {
					if (share < 1) continue;
					let m = groupExercises.get(g);
					if (!m) {
						m = new Map();
						groupExercises.set(g, m);
					}
					addTo(m, id, n);
				}
			}
			const t = totals(list);
			weeks.push({
				week,
				start: isoOf(week),
				workouts: t.workouts,
				planned: plan.plannedIn(week, today),
				plannedWeek: plan.plannedIn(week, week + 6),
				plannedDone: doneOf(list),
				light: p?.light ?? null,
				groups,
				targets: p?.info?.targets ?? null,
				sets: t.sets,
				kg: t.kg,
				minutes: t.minutes,
			});
		}

	const lifts = liftsOf(all, current, bySession, infos, plan, range.from);
	// Weeks in a row are counted over everything, like the streak, whatever the period.
	const everyWeek = new Map<number, Workout[]>();
	for (const w of all) pushTo(everyWeek, w.week, w);
	const finished: Pick<StatsWeek, "planned" | "plannedDone">[] = [];
	if (firstDay != null)
		for (let week = weekOf(firstDay); week < thisWeek; week += 7)
			finished.push({
				planned: plan.plannedIn(week, week + 6),
				plannedDone: doneOf(everyWeek.get(week) ?? []),
			});
	const lightIn = (list: readonly Workout[]) =>
		[...new Set(list.map((w) => w.week))].filter((w) => plans.get(w)?.light)
			.length;
	const pastWeeks = new Set(past.map((w) => w.week)).size;
	const comparable =
		earlier != null &&
		pastWeeks >= ((earlier.to - earlier.from + 1) / 7) * COMPARE_MIN_WEEKS;
	const streak = weekStreak(new Set(all.map((w) => w.week)), today);
	const flags = activePainFlags(now);

	return {
		goal: "strength",
		period,
		from: isoOf(range.from),
		to: isoOf(range.to),
		thisWeek: isoOf(thisWeek),
		firstDay: firstDay == null ? null : isoOf(firstDay),
		streakWeeks: streak,
		summary: {
			now: totals(current),
			before:
				comparable && earlier
					? {
							...totals(past),
							from: isoOf(earlier.from),
							to: isoOf(earlier.to),
						}
					: null,
			lightWeeks: { now: lightIn(current), before: lightIn(past) },
		},
		days: daysOf(current, today, (w) => setsOf(w.id).length),
		weeks,
		lifts,
		muscles: [...groupExercises].map(([group, m]) => ({
			group,
			range: boundsOf(group),
			exercises: [...m]
				.sort((a, b) => b[1] - a[1])
				.slice(0, MUSCLE_EXERCISES_MAX)
				.map(([id, n]) => ({
					exerciseId: id,
					name: infos.get(id)?.name ?? id,
					sets: n,
				})),
		})),
		balance: balanceOf(hardTotals, infos),
		records: latestRecords(new Set(current.map((w) => w.id)), infos),
		insights: insights({
			weeks,
			cropped: firstDay != null && weekOf(firstDay) < range.from,
			thisWeek,
			lifts,
			streak,
			planMet: planMetRun(finished),
			skip: (g) => flags.some((f) => regionCoversGroup(f.region, g)),
		}),
	};
}

/** Days with something done, oldest first, at most the latest DAY_WEEKS weeks. */
function daysOf(
	list: readonly Workout[],
	today: number,
	setsIn: (w: Workout) => number,
): StatsDay[] {
	const from = weekOf(today) - (DAY_WEEKS - 1) * 7;
	const days = new Map<number, StatsDay>();
	for (const w of list) {
		if (w.day < from) continue;
		const d = days.get(w.day) ?? {
			date: isoOf(w.day),
			workouts: [],
			sets: 0,
			minutes: 0,
		};
		d.workouts.push({ id: w.id, title: w.title });
		d.sets += setsIn(w);
		d.minutes += w.minutes;
		days.set(w.day, d);
	}
	return [...days].sort(([a], [b]) => a - b).map(([, d]) => d);
}

/**
 * Estimated 1RM of the lifts done in the period: the main lifts, then the most trained compound
 * lifts. Their trends are read from every workout with them (liftTrend), so the numbers are the
 * exercise page's, whatever the period.
 */
function liftsOf(
	all: readonly Workout[],
	current: readonly Workout[],
	/** The sets read already; a workout without an entry is looked up here. */
	bySession: ReadonlyMap<string, readonly WorkingSet[]>,
	infos: ReadonlyMap<string, ExerciseSummary>,
	plan: ProgrammeHistory,
	from: number,
): StrengthStats["lifts"] {
	const workoutsWith = new Map<string, number>();
	for (const w of current)
		for (const id of new Set(
			(bySession.get(w.id) ?? []).flatMap((s) => {
				const e = infos.get(s.exerciseId);
				// Added weight on bodyweight work is no estimate of a max.
				return e1rmOfSet(s) == null || isBodyweightLoad(e) || isTimedSet(s, e)
					? []
					: s.exerciseId;
			}),
		))
			addTo(workoutsWith, id, 1);
	const main = MAIN_LIFTS.map((l) => MAIN_LIFT_EXERCISE[l]);
	const rank = (id: string) => {
		const i = main.indexOf(id);
		return i < 0 ? main.length : i;
	};
	const chosen = [...workoutsWith]
		.filter(
			([id]) => main.includes(id) || infos.get(id)?.mechanic === "compound",
		)
		.sort(([a, x], [b, y]) => rank(a) - rank(b) || y - x || (a < b ? -1 : 1))
		.slice(0, LIFTS_MAX)
		.map(([id]) => id);
	if (chosen.length === 0) return [];
	/** Per workout and lift: the best estimate, and whether effort was rated. */
	const bests = new Map<
		string,
		Map<string, { e1rm: number; rated: boolean }>
	>();
	const add = (id: string, lift: string, e1rm: number, rated: boolean) => {
		const m = bests.get(id) ?? new Map();
		const b = m.get(lift);
		m.set(lift, {
			e1rm: Math.max(b?.e1rm ?? 0, e1rm),
			rated: rated || b?.rated === true,
		});
		bests.set(id, m);
	};
	for (const [id, sets] of bySession)
		for (const x of sets)
			if (x.e1rmKg != null && chosen.includes(x.exerciseId))
				add(id, x.exerciseId, x.e1rmKg, rirOf(x) != null);
	const older = all.filter((w) => !bySession.has(w.id));
	if (older.length)
		for (const r of db
			.select({
				sessionId: setLogs.sessionId,
				exerciseId: setLogs.exerciseId,
				e1rm: max(setLogs.e1rmKg),
				rated: sql<number>`max(coalesce(${setLogs.rir}, ${setLogs.rpe}) is not null)`,
			})
			.from(setLogs)
			.innerJoin(
				sessionExercises,
				eq(sessionExercises.id, setLogs.sessionExerciseId),
			)
			.innerJoin(sessions, eq(sessions.id, setLogs.sessionId))
			.where(
				and(
					setCounts(undefined, true),
					lte(sessions.startedAt, older[older.length - 1].startedAt),
					inArray(setLogs.exerciseId, chosen),
					ne(setLogs.setType, "warmup"),
					isNotNull(setLogs.e1rmKg),
				),
			)
			.groupBy(setLogs.sessionId, setLogs.exerciseId)
			.all())
			if (!bySession.has(r.sessionId) && r.e1rm != null)
				add(r.sessionId, r.exerciseId, r.e1rm, r.rated === 1);
	const points = new Map<string, LiftPoint[]>();
	for (const w of all)
		for (const [lift, b] of bests.get(w.id) ?? [])
			pushTo(points, lift, {
				day: w.day,
				value: round1(b.e1rm),
				light: (plan.planOf(w)?.phase ?? "build") !== "build",
				rated: b.rated,
			});
	return chosen.map((id) => ({
		exerciseId: id,
		name: infos.get(id)?.name ?? id,
		...liftTrend(points.get(id) ?? [], from),
	}));
}

/** The latest sets that beat something in these workouts, with everything each one beat. */
function latestRecords(
	inPeriod: ReadonlySet<string>,
	infos: ReadonlyMap<string, ExerciseSummary>,
): StatsRecord[] {
	const rows = db
		.select({
			setId: personalRecords.setLogId,
			sessionId: personalRecords.sessionId,
			exerciseId: personalRecords.exerciseId,
			kind: personalRecords.kind,
			repCount: personalRecords.reps,
			value: personalRecords.value,
			previous: personalRecords.previousValue,
			weightKg: personalRecords.weightKg,
			at: personalRecords.achievedAt,
		})
		.from(personalRecords)
		.where(mine(personalRecords))
		.orderBy(desc(personalRecords.achievedAt), asc(personalRecords.setLogId))
		// A set beats each kind at most once; the workout in progress may hold the first ones.
		.limit((RECORDS_MAX + 50) * PR_PRIORITY.length)
		.all();
	const bySet = new Map<string, StatsRecord>();
	for (const { kind, repCount, value, previous, ...set } of rows) {
		if (!inPeriod.has(set.sessionId)) continue;
		const r = bySet.get(set.setId) ?? {
			...set,
			name: infos.get(set.exerciseId)?.name ?? set.exerciseId,
			reps: null,
			kinds: [],
		};
		r.kinds.push({ kind: kind as PrKind, reps: repCount, value, previous });
		bySet.set(set.setId, r);
	}
	const latest = [...bySet.values()].slice(0, RECORDS_MAX);
	if (latest.length === 0) return [];
	const reps = new Map(
		db
			.select({ id: setLogs.id, reps: setLogs.reps })
			.from(setLogs)
			.where(
				mineAnd(
					setLogs,
					inArray(
						setLogs.id,
						latest.map((r) => r.setId),
					),
				),
			)
			.all()
			.map((x) => [x.id, x.reps]),
	);
	return latest.map((r) => ({
		...r,
		reps: reps.get(r.setId) ?? null,
		kinds: r.kinds.sort(
			(a, b) => PR_PRIORITY.indexOf(a.kind) - PR_PRIORITY.indexOf(b.kind),
		),
	}));
}

const LOWER: readonly Group[] = ["quads", "hamstrings", "glutes", "calves"];

/**
 * Hard sets by the exercise's main muscle: upper or lower body, and for the upper body push or
 * pull (the library's `force`). Each set counts once; abs are neither.
 */
function balanceOf(
	hard: ReadonlyMap<string, number>,
	infos: ReadonlyMap<string, ExerciseSummary>,
): StrengthStats["balance"] {
	const total = [...hard.values()].reduce((a, b) => a + b, 0);
	if (total < BALANCE_MIN_SETS) return null;
	const force = new Map(
		db
			.select({ id: exercises.id, force: exercises.force })
			.from(exercises)
			.where(inArray(exercises.id, [...infos.keys()]))
			.all()
			.map((e) => [e.id, e.force]),
	);
	const out = { push: 0, pull: 0, upper: 0, lower: 0 };
	for (const [id, n] of hard) {
		const g = groupOf(infos.get(id)?.primary ?? []);
		if (!g || g === "abs") continue;
		if (LOWER.includes(g)) {
			out.lower += n;
			continue;
		}
		out.upper += n;
		const f = force.get(id);
		if (f === "push" || f === "pull") out[f] += n;
	}
	return out;
}

// --- Health & energy --------------------------------------------------------------------------

/** Running shown as an activity; hidden with the rest of running. */
const RUN_KINDS: readonly StatsKind[] = ["easy_run", "walk_run", "run"];

function healthStats(period: Period, tz: string, now: number): HealthStats {
	const today = localDay(now, tz);
	const running = getUiPrefs().running;
	const finished = workouts(tz, today);
	const sets = workingSets(finished);
	const bySession = new Map<string, WorkingSet[]>();
	for (const s of sets) pushTo(bySession, s.sessionId, s);
	const setsOf = (id: string) => bySession.get(id) ?? [];
	withTime(finished, setsOf);
	// Like the week's count: a workout needs a set or a place in the plan.
	const all = finished.filter(
		(w) => setsOf(w.id).length > 0 || w.planItem != null,
	);
	const acts = [
		...db
			.select()
			.from(activities)
			.where(mine(activities))
			.all()
			.map((a) => ({
				day: Math.floor(Date.parse(`${a.date}T00:00:00Z`) / DAY_MS),
				kind: a.kind as StatsKind,
				minutes: a.minutes,
			})),
		...db
			.select({ at: runs.startedAt, tz: runs.tz, s: runs.durationS })
			.from(runs)
			.where(and(mine(runs), isNull(runs.deletedAt)))
			.all()
			.map((r) => ({
				day: localDay(r.at, r.tz || tz),
				kind: "run" as StatsKind,
				minutes: minutesOf(r.s * 1000),
			})),
	].filter((a) => a.day <= today && (running || !RUN_KINDS.includes(a.kind)));

	const allDays = [...all, ...acts].map((x) => x.day);
	const firstDay = allDays.length ? Math.min(...allDays) : null;
	const range = periodRange(period, today, firstDay ?? today);
	const current = all.filter(inRange(range));
	const moved = acts.filter(inRange(range));

	const days = new Map(
		daysOf(current, today, (w) => setsOf(w.id).length).map((d) => [d.date, d]),
	);
	const kinds = new Map<StatsKind, { count: number; minutes: number }>();
	const addKind = (kind: StatsKind, minutes: number) => {
		const k = kinds.get(kind) ?? { count: 0, minutes: 0 };
		kinds.set(kind, { count: k.count + 1, minutes: k.minutes + minutes });
	};
	for (const w of current)
		addKind(
			w.planItem?.slice(w.planItem.indexOf(":") + 1).startsWith("M")
				? "mobility"
				: "strength",
			w.minutes,
		);
	const heatFrom = weekOf(today) - (DAY_WEEKS - 1) * 7;
	for (const a of moved) {
		addKind(a.kind, a.minutes);
		if (a.day < heatFrom) continue;
		const date = isoOf(a.day);
		const d = days.get(date) ?? { date, workouts: [], sets: 0, minutes: 0 };
		d.minutes += a.minutes;
		d.activities = [
			...(d.activities ?? []),
			{ kind: a.kind, minutes: a.minutes },
		];
		days.set(date, d);
	}

	const inPeriod = new Set(current.map((w) => w.id));
	const done = new Map<string, Set<string>>();
	for (const s of sets) {
		if (!inPeriod.has(s.sessionId)) continue;
		const ids = done.get(s.exerciseId) ?? new Set();
		ids.add(s.sessionId);
		done.set(s.exerciseId, ids);
	}
	const names = new Map(
		done.size ? listExercises([...done.keys()]).map((e) => [e.id, e.name]) : [],
	);
	const streak = weekStreak(new Set(allDays.map(weekOf)), today);
	return {
		goal: "health",
		period,
		from: isoOf(range.from),
		to: isoOf(range.to),
		thisWeek: isoOf(weekOf(today)),
		firstDay: firstDay == null ? null : isoOf(firstDay),
		streakWeeks: streak,
		days: [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
		insights: insights({
			weeks: [],
			cropped: false,
			thisWeek: weekOf(today),
			lifts: [],
			streak,
			planMet: 0,
		}),
		totals: {
			workouts: current.length,
			activities: moved.length,
			minutes: [...kinds.values()].reduce((n, k) => n + k.minutes, 0),
			days: new Set([...current, ...moved].map((x) => x.day)).size,
		},
		kinds: [...kinds]
			.map(([kind, k]) => ({ kind, ...k }))
			.sort((a, b) => b.count - a.count || b.minutes - a.minutes),
		exercises: [...done]
			.map(([id, ids]) => ({
				exerciseId: id,
				name: names.get(id) ?? id,
				workouts: ids.size,
			}))
			.sort((a, b) => b.workouts - a.workouts || (a.name < b.name ? -1 : 1))
			.slice(0, 12),
	};
}
