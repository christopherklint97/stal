// Statistics rules: periods and what they are compared with, weeks in a row, how much a lift
// changed, and the few insights on top. Pure functions over calendar days and weeks (Mon–Sun,
// src/engine/run/days.ts); the server reads the workouts (src/server/stats.ts). Anything the
// data can't carry yet is null: no number is better than a doubtful one.
import type { Group, Phase } from "./comeback.ts";
import { e1rmOfSet, round1, smoothedE1rm } from "./e1rm.ts";
import { DAY_MS, weekOf } from "./run/days.ts";
import { addedKg } from "./settings.ts";
import { UNDER_TARGET } from "./volume.ts";

export const PERIODS = ["4w", "3m", "1y", "all"] as const;
export type Period = (typeof PERIODS)[number];

/** Whole weeks, so a period always holds the same weekdays as the one before it. */
export const PERIOD_WEEKS: Record<Period, number | null> = {
	"4w": 4,
	"3m": 13,
	"1y": 52,
	all: null,
};

/** First and last day (day numbers, both included). */
export type DayRange = { from: number; to: number };

/**
 * The period: whole calendar weeks up to today, the current one included. Charts per week and
 * the totals then cover exactly the same days.
 */
export function periodRange(
	period: Period,
	today: number,
	firstDay: number,
): DayRange {
	const n = PERIOD_WEEKS[period];
	const start = n == null ? -Infinity : weekOf(today) - (n - 1) * 7;
	return { from: Math.max(start, weekOf(firstDay)), to: today };
}

/**
 * The equally long period before it, cut at the same weekday as today, so an unfinished week is
 * never held against a full one. Null for "all", and when training hadn't started by its first
 * day.
 */
export function rangeBefore(
	period: Period,
	today: number,
	firstDay: number,
): DayRange | null {
	const n = PERIOD_WEEKS[period];
	if (n == null) return null;
	const from = weekOf(today) - (2 * n - 1) * 7;
	return firstDay <= from ? { from, to: today - n * 7 } : null;
}

/** An earlier period counts as a comparison when at least this share of its weeks had training. */
export const COMPARE_MIN_WEEKS = 0.5;

/** Weeks in a row with training, up to now. The current week counts once it has some. */
export function weekStreak(weeks: ReadonlySet<number>, today: number): number {
	let w = weekOf(today);
	if (!weeks.has(w)) w -= 7;
	let n = 0;
	for (; weeks.has(w); w -= 7) n++;
	return n;
}

// --- strength ---------------------------------------------------------------------------------

/** Workouts with a lift before its change is worth a number (as many as `isFlat` asks for). */
export const CHANGE_MIN_WORKOUTS = 4;
export const CHANGE_MIN_WEEKS = 2;

export type LiftPoint = {
	at: number;
	e1rm: number;
	/** Done in a planned light week (ramp-in or deload): loads are held back on purpose. */
	light: boolean;
};

export type LiftChange =
	| { status: "ok"; kg: number; pct: number; weeks: number }
	/** This many more workouts with the lift are needed. */
	| { status: "workouts"; more: number }
	/** Enough workouts, too close together. */
	| { status: "weeks" };

/**
 * How much a lift's estimated 1RM changed over its points: the median of the last three against
 * the median of the first three, the same smoothing the engine's trends use. Light weeks are left
 * out: a rise out of the ramp-in is the plan letting go, not new strength.
 */
export function liftChange(points: readonly LiftPoint[]): LiftChange {
	const pts = points
		.filter((p) => !p.light && p.e1rm > 0)
		.sort((a, b) => a.at - b.at);
	if (pts.length < CHANGE_MIN_WORKOUTS)
		return { status: "workouts", more: CHANGE_MIN_WORKOUTS - pts.length };
	const weeks = (pts[pts.length - 1].at - pts[0].at) / (7 * DAY_MS);
	if (weeks < CHANGE_MIN_WEEKS) return { status: "weeks" };
	const values = pts.map((p) => p.e1rm);
	const first = smoothedE1rm(values.slice(0, 3)) as number;
	const last = smoothedE1rm(values) as number;
	return {
		status: "ok",
		kg: round1(last - first),
		pct: ((last - first) / first) * 100,
		weeks: Math.round(weeks),
	};
}

/**
 * Which values were the highest so far, for marking records on a line (oldest first). The first
 * value sets the baseline and is no record, like the record rules (src/engine/records.ts).
 */
export function highestSoFar(values: readonly (number | null)[]): boolean[] {
	let best: number | null = null;
	return values.map((v) => {
		if (v == null) return false;
		const record = best != null && v > best + 0.001;
		best = Math.max(best ?? v, v);
		return record;
	});
}

/**
 * Fewer points for a chart of years: the best of each week, once there are more than `max`.
 * The line keeps its peaks and its shape.
 */
export function weekBests<P extends { at: number }>(
	points: readonly P[],
	value: (p: P) => number,
	max: number,
): P[] {
	if (points.length <= max) return [...points];
	const best = new Map<number, P>();
	for (const p of points) {
		const week = weekOf(Math.floor(p.at / DAY_MS));
		const b = best.get(week);
		if (!b || value(p) > value(b)) best.set(week, p);
	}
	return [...best.values()];
}

type TopSetFields = {
	setType?: string;
	weightKg: number | null;
	reps: number | null;
	rpe?: number | null;
	rir?: number | null;
	seconds?: number | null;
	targetSeconds?: number | null;
};

/**
 * An exercise's best working set in a workout. Lifts: the highest estimated 1RM, then the most
 * kg, then reps. Bodyweight work: the most added weight, then reps. Holds: the longest.
 */
export function topSet<S extends TopSetFields>(
	sets: readonly S[],
	kind: { timed: boolean; bodyweight: boolean },
): S | null {
	const rank = (s: S): number[] =>
		kind.timed
			? [s.seconds ?? 0]
			: kind.bodyweight
				? [addedKg(s.weightKg) ?? 0, s.reps ?? 0]
				: [e1rmOfSet(s) ?? 0, s.weightKg ?? 0, s.reps ?? 0];
	let best: S | null = null;
	for (const s of sets) {
		if (s.setType === "warmup") continue;
		if (!best) {
			best = s;
			continue;
		}
		const a = rank(s);
		const b = rank(best);
		const i = a.findIndex((v, k) => v !== b[k]);
		if (i >= 0 && a[i] > b[i]) best = s;
	}
	return best;
}

// --- weeks and insights -----------------------------------------------------------------------

export type WeekFacts = {
	/** Monday's day number. */
	week: number;
	workouts: number;
	/** Lifting days of the plan that week, up to today; null without a plan. */
	planned: number | null;
	/** Ramp-in or deload week: planned lighter. */
	light: Exclude<Phase, "build"> | null;
	/** Hard sets per muscle group. */
	groups: Partial<Record<Group, number>>;
	/** The plan's sets per muscle group that week; null when no planned session was done. */
	targets: Partial<Record<Group, number>> | null;
};

/** One bar or column: a week, or the average week of several. */
export type WeekSpan = {
	/** Monday of its first week, day number. */
	from: number;
	/** Monday of its last week. */
	to: number;
	/** Weeks averaged. */
	weeks: number;
	/** The week still going on. */
	open: boolean;
	light: WeekFacts["light"];
	/** Averages per week. */
	workouts: number;
	planned: number | null;
	sets: number;
	kg: number;
	groups: Partial<Record<Group, number>>;
	targets: Partial<Record<Group, number>>;
};

/**
 * Weeks as they are, or averaged `size` at a time so years still fit a phone. Spans end at the
 * latest week. The unfinished week never pulls an average down: it only stands on its own.
 */
export function weekSpans(
	weeks: readonly (WeekFacts & { sets: number; kg: number })[],
	thisWeek: number,
	size: number,
): WeekSpan[] {
	const out: WeekSpan[] = [];
	const finished = size > 1 ? weeks.filter((w) => w.week < thisWeek) : weeks;
	for (let end = finished.length; end > 0; end -= size) {
		const list = finished.slice(Math.max(0, end - size), end);
		const mean = (f: (w: (typeof list)[number]) => number | null) => {
			const v = list.flatMap((w) => f(w) ?? []);
			return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
		};
		const byGroup = (f: (w: WeekFacts) => WeekFacts["targets"]) => {
			const m: Partial<Record<Group, number>> = {};
			const known = list.filter((w) => f(w));
			for (const w of known)
				for (const [g, n] of Object.entries(f(w) ?? {}) as [Group, number][])
					m[g] = (m[g] ?? 0) + n / known.length;
			return m;
		};
		const light = list.filter((w) => w.light);
		out.push({
			from: list[0].week,
			to: list[list.length - 1].week,
			weeks: list.length,
			open: list[0].week >= thisWeek,
			light: light.length * 2 > list.length ? light[0].light : null,
			workouts: mean((w) => w.workouts) ?? 0,
			planned: mean((w) => w.planned),
			sets: mean((w) => w.sets) ?? 0,
			kg: mean((w) => w.kg) ?? 0,
			groups: byGroup((w) => w.groups),
			targets: byGroup((w) => w.targets),
		});
	}
	return out.reverse();
}

/** Weeks per bar so at most `max` bars are drawn: 1, then whole blocks of four weeks. */
export const spanSize = (weeks: number, max: number): number =>
	weeks <= max ? 1 : Math.ceil(weeks / max / 4) * 4;

/** How many of the latest weeks in a row pass, newest first. */
function latestRun(
	weeks: readonly WeekFacts[],
	ok: (w: WeekFacts) => boolean,
): number {
	let n = 0;
	for (let i = weeks.length - 1; i >= 0 && ok(weeks[i]); i--) n++;
	return n;
}

export type Insight =
	| {
			kind: "lift_up";
			exerciseId: string;
			name: string;
			kg: number;
			weeks: number;
	  }
	| { kind: "under_target"; group: Group; weeks: number }
	| { kind: "plan_met"; weeks: number }
	| { kind: "streak"; weeks: number };

/** A rise worth a sentence: at least a plate step, and more than day-to-day noise. */
export const INSIGHT_MIN_KG = 2.5;
export const INSIGHT_MIN_PCT = 2;
export const INSIGHT_UNDER_WEEKS = 3;
export const INSIGHT_PLAN_WEEKS = 2;
export const INSIGHT_STREAK_WEEKS = 3;
export const INSIGHT_MAX = 4;

/**
 * Plain facts worth saying first, from finished weeks only. Under target needs three finished
 * ordinary weeks in a row with training and a target, each clearly under it; light weeks never
 * count, and a group in `skip` (a pain note) is left alone.
 */
export function insights(input: {
	weeks: readonly WeekFacts[];
	/** Monday of the unfinished week. */
	thisWeek: number;
	lifts: readonly { exerciseId: string; name: string; change: LiftChange }[];
	streak: number;
	skip?: (g: Group) => boolean;
}): Insight[] {
	const done = input.weeks.filter((w) => w.week < input.thisWeek);
	const out: Insight[] = input.lifts
		.flatMap((l) =>
			l.change.status === "ok" &&
			l.change.kg >= INSIGHT_MIN_KG &&
			l.change.pct >= INSIGHT_MIN_PCT
				? [{ ...l, change: l.change }]
				: [],
		)
		.sort((a, b) => b.change.pct - a.change.pct)
		.slice(0, 2)
		.map((l) => ({
			kind: "lift_up",
			exerciseId: l.exerciseId,
			name: l.name,
			kg: l.change.kg,
			weeks: l.change.weeks,
		}));
	const groups = Object.keys(done.at(-1)?.targets ?? {}) as Group[];
	const under = groups
		.filter((g) => !input.skip?.(g))
		.map((group) => ({
			group,
			weeks: latestRun(done, (w) => {
				const target = w.targets?.[group] ?? 0;
				return (
					w.workouts > 0 &&
					!w.light &&
					target > 0 &&
					(w.groups[group] ?? 0) < target * UNDER_TARGET
				);
			}),
		}))
		.filter((u) => u.weeks >= INSIGHT_UNDER_WEEKS)
		.sort((a, b) => b.weeks - a.weeks)[0];
	if (under) out.push({ kind: "under_target", ...under });
	const met = latestRun(
		done,
		(w) => w.planned != null && w.planned > 0 && w.workouts >= w.planned,
	);
	if (met >= INSIGHT_PLAN_WEEKS) out.push({ kind: "plan_met", weeks: met });
	else if (input.streak >= INSIGHT_STREAK_WEEKS)
		out.push({ kind: "streak", weeks: input.streak });
	return out.slice(0, INSIGHT_MAX);
}
