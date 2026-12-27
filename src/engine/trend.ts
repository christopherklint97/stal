// e1RM trends and plateau detection. 02 §2.1 (e1RM trend signal), §2.2 (plateau
// definition), §8.4 lift_trend / plateau. The validity of e1RM inputs is [M] (LeSuer et al.
// 1997); using its slope as a plateau detector is an engineering choice [W], so every threshold
// here is a named constant.

import { LEVEL_WEEKS } from "./stats.ts";

export type Point = { at: number; e1rm: number };

const DAY = 86_400_000;
const WEEK = 7 * DAY;

const best = (points: readonly Point[]) =>
	points.reduce((m, p) => Math.max(m, p.e1rm), 0);

/** Points from `from` (exclusive) up to `to`. */
const within = (points: readonly Point[], from: number, to: number) =>
	points.filter((p) => p.at > from && p.at <= to);

/**
 * How much the best changed from one stretch to the next, in % of the earlier. Lower only counts
 * when two earlier sessions were above the new best: one unusually good day isn't a level lost.
 */
function changePct(before: readonly Point[], after: readonly Point[]): number {
	const was = best(before);
	const is = best(after);
	if (was === 0 || is === 0) return 0;
	if (is < was && before.filter((p) => p.e1rm > is).length < 2) return 0;
	return ((is - was) / was) * 100;
}

export type Trend = {
	/** Best of the last three weeks against the three before, in % per week. */
	slopePctWk: number;
	/** Qualifying sessions in the window. */
	n: number;
	/** Weeks between the first and last point in the window. */
	spanWeeks: number;
	/** The level now: the best e1RM of the three weeks up to the last point. */
	current: number | null;
};

/**
 * 02 §8.4 lift_trend: the best e1RM of the last three weeks against the best of the three before.
 * Programmes alternate heavy and light days, so a median of the last sessions (02 §2.1) read the
 * light day and hid the heavy ones: a lift that went up looked flat. The best of three weeks
 * holds both kinds (stats.ts LEVEL_WEEKS), and two stretches of the same length compare fairly.
 */
export function liftTrend(points: readonly Point[], now: number): Trend {
	const span = LEVEL_WEEKS * WEEK;
	const pts = within(points, now - 2 * span, now)
		.filter((p) => p.e1rm > 0)
		.sort((a, b) => a.at - b.at);
	const last = pts.at(-1);
	if (!last) return { slopePctWk: 0, n: 0, spanWeeks: 0, current: null };
	return {
		slopePctWk:
			changePct(
				within(pts, now - 2 * span, now - span),
				within(pts, now - span, now),
			) / LEVEL_WEEKS,
		n: pts.length,
		spanWeeks: (last.at - pts[0].at) / WEEK,
		current: best(within(pts, last.at - span, last.at)),
	};
}

/** Falling: more than this per week (02 §8.2 regressed). */
export const FALL_SLOPE_PCT_WK = 0.5;
/** Or this far under the three weeks before, in the last two weeks (design choice). */
export const FALL_PCT = 2.5;
const FALL_WEEKS = 2;

/**
 * The lift is losing strength. The best of three weeks hides a drop until the old best is out of
 * it, so the last two weeks are also read on their own: a falling lift must not get more volume.
 */
export function isFalling(points: readonly Point[], now: number): boolean {
	const t = liftTrend(points, now);
	if (t.n < 4) return false;
	if (t.slopePctWk < -FALL_SLOPE_PCT_WK) return true;
	const from = now - FALL_WEEKS * WEEK;
	const recent = within(points, from, now);
	return (
		recent.length >= 2 &&
		changePct(within(points, from - LEVEL_WEEKS * WEEK, from), recent) <=
			-FALL_PCT
	);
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
	const trend = liftTrend(input.points, input.now);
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
