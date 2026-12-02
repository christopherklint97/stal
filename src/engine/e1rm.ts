// Estimated one-rep max. Research: 02-training-science §1.1 and engine spec §8.1.
// - Epley, valid up to ~10–12 reps to failure (LeSuer et al. 1997; Reynolds et al. 2006).
// - RPE is converted to reps in reserve with the RIR-based RPE scale (Zourdos et al. 2016;
//   Helms et al. 2016): RIR = 10 − RPE. With RPE or RIR, the estimate uses reps + RIR
//   ("reps to failure"); without either, the set is taken as done to failure (plain Epley).
// - Stored e1RMs, PRs and charts keep that honest reading. Prescriptions read unrated sets with
//   the plan's target RIR when the target reps were hit (effectiveRir below), so a session done
//   exactly as planned but not rated doesn't lower the next load.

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

/**
 * Most reps in reserve an unrated set is assumed to have had: RPE 6, the easiest the ramp-in
 * plans (RAMP_RIR in src/engine/comeback.ts). Design choice: an assumption never goes further.
 */
export const ASSUMED_RIR_MAX = 4;
/**
 * An unrated set short of its target reps is assumed taken to failure (RIR 0). Design choice:
 * missing reps is the best sign the set was hard, and RIR 0 reads the set exactly as plain Epley
 * did before, so a missed set can never raise the estimate.
 */
export const ASSUMED_MISSED_RIR = 0;

export type EffectiveRir = {
	rir: number | null;
	/** How the RIR was found: logged, assumed from the plan, or nothing to go on. */
	source: "logged" | "assumed_met" | "assumed_missed" | "none";
};

/**
 * Reps in reserve the engine estimates from, for a set whose logged effort may be missing.
 * - A logged RIR or RPE (already folded into `set.rir`) wins.
 * - Unrated, with a target RIR, at or past the target reps: the target was met, so the planned
 *   RIR (at most ASSUMED_RIR_MAX).
 * - Unrated and short of the target reps: ASSUMED_MISSED_RIR.
 * - No target: null, i.e. plain Epley as before.
 * An assumption never pushes reps + RIR past `maxReps` (Epley's valid range), so it can't remove
 * an estimate the set gives on its own; there it falls back towards plain Epley (conservative).
 */
export function effectiveRir(
	set: { reps: number | null; rir: number | null },
	target: { rir: number | null; reps: number | null },
	maxReps = MAX_REPS_TO_FAILURE,
): EffectiveRir {
	if (set.rir != null) return { rir: set.rir, source: "logged" };
	if (target.rir == null || target.reps == null || set.reps == null)
		return { rir: null, source: "none" };
	if (set.reps < target.reps)
		return { rir: ASSUMED_MISSED_RIR, source: "assumed_missed" };
	const planned = Math.min(Math.max(0, target.rir), ASSUMED_RIR_MAX);
	return {
		rir: Math.max(0, Math.min(planned, maxReps - set.reps)),
		source: "assumed_met",
	};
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
