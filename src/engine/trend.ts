// e1RM trends and plateau detection. 02 §2.1 (e1RM trend signal), §2.2 (plateau
// definition), §8.4 lift_trend / plateau. The validity of e1RM inputs is [M] (LeSuer et al.
// 1997); using its slope as a plateau detector is an engineering choice [W], so every threshold
// here is a named constant.

import { LEVEL_WEEKS } from "./stats.ts";

export type Point = { at: number; e1rm: number };

const DAY = 86_400_000;
const WEEK = 7 * DAY;

/**
 * The level at each point: the best e1RM of the three weeks up to it, the same reading as
 * Statistics (stats.ts LEVEL_WEEKS). Programmes alternate heavy and light days, so a median of
 * the last sessions (02 §2.1) read the light day and hid the heavy ones: a lift that went up
 * looked flat. `points` in time order.
 */
export function levelsOf(points: readonly Point[]): number[] {
	return points.map((p, i) =>
		points
			.slice(0, i + 1)
			.reduce(
				(m, x) => (x.at > p.at - LEVEL_WEEKS * WEEK ? Math.max(m, x.e1rm) : m),
				0,
			),
	);
}

/** Ordinary least squares slope of y over x. */
export function olsSlope(xs: readonly number[], ys: readonly number[]): number {
	const n = xs.length;
	if (n < 2) return 0;
	const mx = xs.reduce((a, b) => a + b, 0) / n;
	const my = ys.reduce((a, b) => a + b, 0) / n;
	let num = 0;
	let den = 0;
	for (let i = 0; i < n; i++) {
		num += (xs[i] - mx) * (ys[i] - my);
		den += (xs[i] - mx) ** 2;
	}
	return den === 0 ? 0 : num / den;
}

export type Trend = {
	/** Slope of the levels in % of their mean per week. */
	slopePctWk: number;
	/** Qualifying sessions in the window. */
	n: number;
	/** Weeks between the first and last point in the window. */
	spanWeeks: number;
	/** The level now: the best e1RM of the three weeks up to the last point. */
	current: number | null;
};

/** 02 §8.4 lift_trend over the last `weeks` weeks. */
export function liftTrend(
	points: readonly Point[],
	now: number,
	weeks = 6,
): Trend {
	const past = points
		.filter((p) => p.at <= now && p.e1rm > 0)
		.sort((a, b) => a.at - b.at);
	const pts = past.filter((p) => p.at > now - weeks * WEEK);
	if (pts.length === 0)
		return { slopePctWk: 0, n: 0, spanWeeks: 0, current: null };
	// The first levels look back past the window's start.
	const levels = levelsOf(past).slice(-pts.length);
	const slopePerMs = olsSlope(
		pts.map((p) => p.at),
		levels,
	);
	const mean = levels.reduce((a, b) => a + b, 0) / levels.length;
	return {
		slopePctWk: mean > 0 ? ((slopePerMs * WEEK) / mean) * 100 : 0,
		n: pts.length,
		spanWeeks: (pts[pts.length - 1].at - pts[0].at) / WEEK,
		current: levels[levels.length - 1],
	};
}

/** 02 §2.2: flat = slope ≤ +0.25 %/week over ≥ 4 weeks (trained lifter thresholds). */
export const PLATEAU_SLOPE_PCT_WK = 0.25;
export const PLATEAU_MIN_WEEKS = 4;
/** 02 §2.2: at least 6 qualifying sessions in the window. */
export const PLATEAU_MIN_SESSIONS = 6;
/** 02 §2.2: adherence ≥ 80 % of planned sets. */
export const PLATEAU_MIN_ADHERENCE = 0.8;

/** e1RM trend flat or falling over ≥ 4 weeks (deload signal and plateau core). */
export function isFlat(t: Trend): boolean {
	return (
		t.n >= 4 &&
		t.spanWeeks >= PLATEAU_MIN_WEEKS - 0.5 &&
		t.slopePctWk <= PLATEAU_SLOPE_PCT_WK
	);
}

export type PlateauCheck = {
	plateau: boolean;
	trend: Trend;
	/** Why not, when not: too_few_sessions | too_short | deload_in_window | low_adherence | progressing */
	because: string | null;
};

/** 02 §2.2 / §8.4 plateau(ex). A stall on one exposure is not a plateau. */
export function plateauCheck(input: {
	points: readonly Point[];
	now: number;
	/** Times of deload exposures; any in the window means "wait". */
	deloadAts: readonly number[];
	/** Done ÷ planned working sets in the window (null = unknown, treated as fine). */
	adherence: number | null;
}): PlateauCheck {
	const trend = liftTrend(input.points, input.now, 6);
	const fail = (because: string) => ({ plateau: false, trend, because });
	if (trend.n < PLATEAU_MIN_SESSIONS) return fail("too_few_sessions");
	if (trend.spanWeeks < PLATEAU_MIN_WEEKS - 0.5) return fail("too_short");
	const from = input.now - 6 * WEEK;
	if (input.deloadAts.some((t) => t > from)) return fail("deload_in_window");
	if (input.adherence != null && input.adherence < PLATEAU_MIN_ADHERENCE)
		return fail("low_adherence");
	if (trend.slopePctWk > PLATEAU_SLOPE_PCT_WK) return fail("progressing");
	return { plateau: true, trend, because: null };
}
