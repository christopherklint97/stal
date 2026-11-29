// Estimated one-rep max. Research: 02-training-science §1.1 and engine spec §8.1.
// - Epley, valid up to ~10–12 reps to failure (LeSuer et al. 1997; Reynolds et al. 2006).
// - RPE is converted to reps in reserve with the RIR-based RPE scale (Zourdos et al. 2016;
//   Helms et al. 2016): RIR = 10 − RPE. With RPE or RIR, the estimate uses reps + RIR
//   ("reps to failure"); without either, the set is taken as done to failure (plain Epley).

/** Sets with more reps to failure than this give no estimate (§8.1: r > 12 → None). */
export const MAX_REPS_TO_FAILURE = 12;

/** Reps in reserve from whichever effort rating the set has (RIR wins if both). */
export function rirOf(effort: {
	rpe?: number | null;
	rir?: number | null;
}): number | null {
	if (effort.rir != null && Number.isFinite(effort.rir))
		return Math.max(0, effort.rir);
	if (effort.rpe != null && Number.isFinite(effort.rpe))
		return Math.max(0, 10 - effort.rpe);
	return null;
}

/** e1RM in kg, or null when the set can't give a valid estimate. */
export function e1rm(
	load: number | null | undefined,
	reps: number | null | undefined,
	rir: number | null = null,
): number | null {
	if (load == null || reps == null || !(load > 0) || !(reps >= 1)) return null;
	const r = reps + (rir ?? 0);
	if (r <= 1) return load;
	if (r > MAX_REPS_TO_FAILURE) return null;
	return load * (1 + r / 30);
}

/** e1RM of a logged set (uses its RPE/RIR when present). */
export function e1rmOfSet(set: {
	weightKg?: number | null;
	reps?: number | null;
	rpe?: number | null;
	rir?: number | null;
}): number | null {
	return e1rm(set.weightKg, set.reps, rirOf(set));
}

/** Fraction of e1RM that allows `reps` with `rir` in reserve (inverse Epley, §8.1 pct_for). */
export function pctFor(reps: number, rir: number): number {
	const r = reps + rir;
	return r <= 1 ? 1 : 1 / (1 + r / 30);
}

/** Median of the last three session-best e1RMs, oldest first in, as §8.1 `smoothed_e1rm`. */
export function smoothedE1rm(sessionBests: readonly number[]): number | null {
	const last = sessionBests.slice(-3).filter((v) => v > 0);
	if (last.length === 0) return null;
	const sorted = [...last].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Round to one decimal for display and storage. */
export const round1 = (n: number) => Math.round(n * 10) / 10;
