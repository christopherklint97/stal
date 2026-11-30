// Pre-workout readiness check-in: sleep, soreness and stress, 1–5 each.
// Evidence: subjective wellness items (Hooper & Mackinnon 1995 style) respond to training load
// better than objective markers (Saw et al. 2016 systematic review) [M]; 02 §2.1, §8.4
// readiness_today (wellness below the 28-day mean − 1 SD). Single readings are noisy, so a low
// check-in only trims that day's session a little, and it counts as one deload signal of the
// several that must agree (02 §2.3).
//
// Hard rule: a check-in can only take away, never add. At most −1 set per exercise and −5 %
// load (the same cut the engine spec's RPE mode makes on a LOW readiness day, §8.2).

export type Checkin = { sleep: number; soreness: number; stress: number };

/** Readiness 1–5, higher = readier: mean of sleep, inverted soreness and inverted stress. */
export function readinessScore(c: Checkin): number {
	return (c.sleep + (6 - c.soreness) + (6 - c.stress)) / 3;
}

/** At or below this the day counts as low (design choice: "2 of 3 items on the bad side"). */
export const LOW_SCORE = 2.5;
/** Personal-baseline rule needs this many earlier check-ins (design choice). */
export const BASELINE_MIN = 5;

export type ReadinessLevel = "low" | "normal";

export function readinessLevel(
	c: Checkin,
	earlier: readonly Checkin[] = [],
): {
	level: ReadinessLevel;
	score: number;
	reason: "absolute" | "baseline" | null;
} {
	const score = readinessScore(c);
	if (score <= LOW_SCORE) return { level: "low", score, reason: "absolute" };
	if (earlier.length >= BASELINE_MIN && score <= 3) {
		const xs = earlier.map(readinessScore);
		const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
		const sd = Math.sqrt(
			xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1),
		);
		// 02 §8.4: wellness_today < wellness_28d_mean − 1 × SD.
		if (sd > 0 && score < mean - sd)
			return { level: "low", score, reason: "baseline" };
	}
	return { level: "normal", score, reason: null };
}

/** The most a check-in may change: one set per exercise and 5 % of the load. */
export const READINESS_MAX_SET_CUT = 1;
export const READINESS_LOAD_FACTOR = 0.95;
