// Statistics rules: periods and what they are compared with, weeks in a row, how much a lift
// changed, and the few insights on top. Pure functions over calendar days and weeks (Mon–Sun,
// src/engine/run/days.ts); the server reads the workouts (src/server/stats.ts). Anything the
// data can't carry yet is null: no number is better than a doubtful one.
import type { Group, Phase } from "./comeback.ts";
import { prescriptionE1rm, rirOf, round1 } from "./e1rm.ts";
import { weekOf } from "./run/days.ts";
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

// --- progress of a lift -------------------------------------------------------------------------

/**
 * A level is the best of this many calendar weeks up to it. Programmes alternate heavy and light
 * days, some over two weeks, so a single workout says which day it was, not how strong someone
 * is; the best of three weeks always holds both kinds.
 */
export const LEVEL_WEEKS = 3;

/** One workout's best in some measure. */
export type LiftPoint = {
	/** Local day number. */
	day: number;
	value: number;
	/** Done in a planned light week (ramp-in or deload): loads are held back on purpose. */
	light: boolean;
	/** Effort was rated (RIR or RPE). Estimates from rated sets run higher for the same set. */
	rated?: boolean;
};

export type LiftLevel = {
	/** The last workout with the lift in its week. */
	day: number;
	value: number;
	/** The workout the level comes from. */
	from: number;
	/** Can be held against other levels; false in the ramp-in, the first weeks and so on. */
	counted: boolean;
	/** Higher than every level before it. */
	high: boolean;
};

export type LiftChange =
	| { status: "ok"; by: number; pct: number; weeks: number }
	/** This many more ordinary weeks with the lift are needed. */
	| { status: "weeks"; more: number };

export type LiftTrend = {
	/** One per week trained, oldest first. The last one is where the lift is now. */
	levels: LiftLevel[];
	/** The last level against the first one counted: the two ends of the line. */
	change: LiftChange;
};

type LiftWeek = {
	week: number;
	day: number;
	best: LiftPoint;
	/** Any workout with the lift that wasn't planned light. */
	ordinary: boolean;
	rated: boolean;
};

/**
 * A lift's level week by week, and how it changed since the period's start (`from`, a Monday;
 * -Infinity for all). `points` is every workout with the lift, so what counts doesn't depend on
 * the period. The rules:
 * - A level counts from the third ordinary week on, and again after a break longer than the
 *   three weeks it looks back. Light weeks don't count towards it: a rise out of the ramp-in is
 *   the plan letting go, not new strength. What was lifted in them still shows, so the level
 *   never drops because the ramp-in ended with a heavy day.
 * - Levels from rated and from unrated sets are never held against each other.
 * - The change is level against level at least three weeks apart, so no workout is in both. In a
 *   shorter period than the lift's history it starts from the level just before the period, and
 *   the line does too.
 */
export function liftTrend(
	points: readonly LiftPoint[],
	from = Number.NEGATIVE_INFINITY,
): LiftTrend {
	const span = LEVEL_WEEKS * 7;
	const byWeek = new Map<number, LiftWeek>();
	const best = (a: LiftPoint, b: LiftPoint) => (b.value > a.value ? b : a);
	for (const p of points) {
		const week = weekOf(p.day);
		const w = byWeek.get(week) ?? {
			week,
			day: p.day,
			best: p,
			ordinary: false,
			rated: false,
		};
		w.day = Math.max(w.day, p.day);
		w.best = best(w.best, p);
		w.ordinary ||= !p.light;
		w.rated ||= p.rated === true;
		byWeek.set(week, w);
	}
	const weeks = [...byWeek.values()].sort((a, b) => a.week - b.week);

	const all: (LiftLevel & { week: number; rated: boolean })[] = [];
	let rated = false;
	/** Ordinary weeks behind the level that it can be read from. */
	let run = 0;
	let last: number | null = null;
	let highest: number | null = null;
	for (const [i, w] of weeks.entries()) {
		const recent = weeks
			.slice(Math.max(0, i - LEVEL_WEEKS + 1), i + 1)
			.filter((x) => x.week > w.week - span);
		const ordinary = recent.filter((x) => x.ordinary);
		const now = recent.some((x) => x.rated);
		if (last != null && w.week - last > span) run = 0;
		// Ratings began this week; or the last rated week has just dropped out of view, and
		// every week in it is unrated.
		else if (now !== rated)
			run = now ? 0 : ordinary.length - (w.ordinary ? 1 : 0);
		rated = now;
		if (w.ordinary) {
			run++;
			last = w.week;
		}
		const source = recent.map((x) => x.best).reduce(best);
		all.push({
			week: w.week,
			day: w.day,
			value: source.value,
			from: source.day,
			counted: ordinary.length > 0 && run >= LEVEL_WEEKS,
			high: highest != null && source.value > highest + 0.001,
			rated,
		});
		highest = Math.max(highest ?? source.value, source.value);
	}

	const end = all.at(-1);
	if (!end)
		return { levels: [], change: { status: "weeks", more: 2 * LEVEL_WEEKS } };
	const comparable = all.map((l) =>
		l.counted && l.rated === end.rated ? l : { ...l, counted: false },
	);
	const counted = comparable.filter((l) => l.counted);
	const start =
		counted.findLast(
			(l) =>
				l.week <= Math.min(from - 7, end.week - span) && l.week >= from - 28,
		) ?? counted.find((l) => l.week >= from);
	const levels = comparable
		.filter((l) => l.week >= (start ? Math.min(start.week, from) : from))
		.map(({ week: _w, rated: _r, ...l }) => l);
	const change = ((): LiftChange => {
		if (!end.counted) {
			// Back in light weeks after a break, none of the earlier ones are in view.
			const have = last != null && end.week - last < span ? run : 0;
			return {
				status: "weeks",
				more: LEVEL_WEEKS - have + (start ? 0 : LEVEL_WEEKS),
			};
		}
		const apart = start ? end.week - start.week : 0;
		if (!start || apart < span)
			return { status: "weeks", more: LEVEL_WEEKS - apart / 7 };
		const by = round1(end.value - start.value);
		return {
			status: "ok",
			by,
			pct: (by / start.value) * 100,
			weeks: apart / 7,
		};
	})();
	return { levels, change };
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
 * An exercise's best working set in a workout, for History and the comparison. Lifts: the
 * highest estimated 1RM, then the most kg, then reps. A set of more than 12 reps to failure has
 * no estimate to show, but it still has to be ranked: here it counts as 12, as when loads are
 * prescribed (prescriptionE1rm), so 80 kg × 10 with 3 in reserve beats 60 kg × 8. Bodyweight
 * work: the most added weight, then reps. Holds: the longest.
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
				: [
						prescriptionE1rm(s.weightKg, s.reps, rirOf(s)) ?? 0,
						s.weightKg ?? 0,
						s.reps ?? 0,
					];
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
	/** How many of the plan's own workouts were done (plannedDone below). */
	plannedDone: number;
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
	/** The plan's workouts done; every workout in weeks without a plan. */
	done: number;
	sets: number;
	kg: number;
	groups: Partial<Record<Group, number>>;
	targets: Partial<Record<Group, number>>;
};

/**
 * The plan's workouts among these, the one count for "done of planned" (Statistics, the weekly
 * review and the coach): started from a session of a programme, with at least one working set
 * done, each session once. An extra on top of the plan, a workout of one's own or an empty one
 * never stands in for a planned workout.
 */
export function plannedDone(
	workouts: readonly {
		/** The programme session it was started from; null for any other workout. */
		session: string | null;
		extra: boolean;
		sets: number;
	}[],
): number {
	return new Set(
		workouts.flatMap((w) =>
			w.session != null && !w.extra && w.sets > 0 ? w.session : [],
		),
	).size;
}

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
			done: mean((w) => (w.planned == null ? w.workouts : w.plannedDone)) ?? 0,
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
function latestRun<W>(weeks: readonly W[], ok: (w: W) => boolean): number {
	let n = 0;
	for (let i = weeks.length - 1; i >= 0 && ok(weeks[i]); i--) n++;
	return n;
}

/** Finished weeks in a row, up to now, with every planned workout done (oldest first in). */
export const planMetRun = (
	finished: readonly Pick<WeekFacts, "planned" | "plannedDone">[],
): number =>
	latestRun(
		finished,
		(w) => w.planned != null && w.planned > 0 && w.plannedDone >= w.planned,
	);

export type Insight =
	| {
			kind: "lift_up";
			exerciseId: string;
			name: string;
			kg: number;
			weeks: number;
	  }
	/** `atLeast`: the run goes back to the start of the chosen period, maybe further. */
	| { kind: "under_target"; group: Group; weeks: number; atLeast: boolean }
	| { kind: "plan_met"; weeks: number }
	| { kind: "streak"; weeks: number };

/**
 * A rise worth a sentence: at least a plate step, and more than day-to-day noise. With workouts
 * that vary by 2 % around no progress at all, the second of two levels is 5 % higher in 1 case of
 * 100 (3 %: 1 in 20).
 */
export const INSIGHT_MIN_KG = 2.5;
export const INSIGHT_MIN_PCT = 5;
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
	/** The period's weeks. */
	weeks: readonly WeekFacts[];
	/** There was training before the period. */
	cropped: boolean;
	/** Monday of the unfinished week. */
	thisWeek: number;
	lifts: readonly { exerciseId: string; name: string; change: LiftChange }[];
	/** Weeks in a row with training, and with every planned workout done, whatever the period. */
	streak: number;
	planMet: number;
	skip?: (g: Group) => boolean;
}): Insight[] {
	const done = input.weeks.filter((w) => w.week < input.thisWeek);
	const out: Insight[] = input.lifts
		.flatMap((l) =>
			l.change.status === "ok" &&
			l.change.by >= INSIGHT_MIN_KG &&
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
			kg: l.change.by,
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
	if (under)
		out.push({
			kind: "under_target",
			...under,
			atLeast: input.cropped && under.weeks === done.length,
		});
	if (input.planMet >= INSIGHT_PLAN_WEEKS)
		out.push({ kind: "plan_met", weeks: input.planMet });
	else if (input.streak >= INSIGHT_STREAK_WEEKS)
		out.push({ kind: "streak", weeks: input.streak });
	return out.slice(0, INSIGHT_MAX);
}
