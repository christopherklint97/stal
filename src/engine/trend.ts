// e1RM trends, plateau detection and projections. 02 §2.1 (e1RM trend signal), §2.2 (plateau
// definition), §8.4 lift_trend / plateau. The validity of e1RM inputs is [M] (LeSuer et al.
// 1997); using its slope as a plateau detector is an engineering choice [W], so every threshold
// here is a named constant.

export type Point = { at: number; e1rm: number };

const DAY = 86_400_000;
const WEEK = 7 * DAY;

/** Rolling median of 3 (02 §2.1: "smoothed (rolling median of 3 sessions)"). */
export function rollingMedian3(values: readonly number[]): number[] {
	return values.map((_, i) => {
		const w = values.slice(Math.max(0, i - 2), i + 1);
		const s = [...w].sort((a, b) => a - b);
		const m = Math.floor(s.length / 2);
		return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
	});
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
	/** Slope of the smoothed series in % of its mean per week. */
	slopePctWk: number;
	/** Qualifying sessions in the window. */
	n: number;
	/** Weeks between the first and last point in the window. */
	spanWeeks: number;
	/** Latest smoothed e1RM. */
	current: number | null;
};

/** 02 §8.4 lift_trend over the last `weeks` weeks. */
export function liftTrend(
	points: readonly Point[],
	now: number,
	weeks = 6,
): Trend {
	const pts = points
		.filter((p) => p.at > now - weeks * WEEK && p.at <= now && p.e1rm > 0)
		.sort((a, b) => a.at - b.at);
	if (pts.length === 0)
		return { slopePctWk: 0, n: 0, spanWeeks: 0, current: null };
	const smooth = rollingMedian3(pts.map((p) => p.e1rm));
	const slopePerMs = olsSlope(
		pts.map((p) => p.at),
		smooth,
	);
	const mean = smooth.reduce((a, b) => a + b, 0) / smooth.length;
	return {
		slopePctWk: mean > 0 ? ((slopePerMs * WEEK) / mean) * 100 : 0,
		n: pts.length,
		spanWeeks: (pts[pts.length - 1].at - pts[0].at) / WEEK,
		current: smooth[smooth.length - 1],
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

/**
 * Projected e1RM `weeksAhead` from now if the current trend holds. Gains are capped at 1 %/week
 * (design choice: short noisy series overstate slopes) and a falling trend projects flat, since
 * the plan reacts to it (deload or a fix) rather than letting it continue.
 */
export const PROJECTION_MAX_PCT_WK = 1;
export function projectE1rm(t: Trend, weeksAhead: number): number | null {
	if (t.current == null || t.n < 3) return null;
	const rate = Math.min(PROJECTION_MAX_PCT_WK, Math.max(0, t.slopePctWk));
	return t.current * (1 + (rate / 100) * weeksAhead);
}
