// Weekly hard sets per muscle group and their per-mesocycle adjustment.
// 02 §1.2: count hard sets (≈ 4 RIR or closer); direct sets 1, synergist sets ½ (fractional
// counting, Pelland et al. 2026 [M]). Start at 10–12 sets per muscle per week (Schoenfeld et
// al. 2017 [M–S]; ACSM 2026 ~10 [S]) and adjust ±2 per mesocycle within 8–20 (design choice,
// RP-style ramp [W]; engine spec §8.2 adjust_volume_at_mesocycle_end).
import type { Group } from "./comeback.ts";
import { groupWeights } from "./groups.ts";

/** A set counts as hard at this many reps in reserve or fewer (02 §1.2); unknown RIR counts. */
export const HARD_SET_MAX_RIR = 4;

/** Groups with a direct weekly target in the 8–20 band (02 §1.2). */
export const MAJOR: readonly Group[] = [
	"chest",
	"back",
	"shoulders",
	"quads",
	"hamstrings",
];
/**
 * Arms, calves and abs get fewer direct sets because pressing, pulling and squatting already
 * count half a set each for them (fractional counting); their direct targets move in a lower
 * band (design choice, matching the comeback programme's BUILD_TARGETS).
 */
export const BOUNDS: Record<"major" | "minor", [number, number]> = {
	major: [8, 20],
	minor: [4, 12],
};
export const STEP = 2;

export const boundsOf = (g: Group): [number, number] =>
	MAJOR.includes(g) ? BOUNDS.major : BOUNDS.minor;

export type CountedSet = {
	exerciseId: string;
	setType: string;
	rir: number | null;
};

export type MuscleMap = (
	exerciseId: string,
) => { primary: readonly string[]; secondary: readonly string[] } | undefined;

/** Counts towards weekly volume: not a warm-up, and close enough to failure (or not rated). */
export const isHardSet = (s: Pick<CountedSet, "setType" | "rir">): boolean =>
	s.setType !== "warmup" && (s.rir == null || s.rir <= HARD_SET_MAX_RIR);

/** Hard sets per group from logged sets (fractional counting). */
export function hardSetsByGroup(
	sets: readonly CountedSet[],
	muscles: MuscleMap,
): Partial<Record<Group, number>> {
	const out: Partial<Record<Group, number>> = {};
	for (const s of sets) {
		if (!isHardSet(s)) continue;
		const m = muscles(s.exerciseId);
		if (!m) continue;
		for (const [g, w] of groupWeights(m.primary, m.secondary))
			out[g] = (out[g] ?? 0) + w;
	}
	return out;
}

/** Sets per group from counts per exercise, planned or done (same counting). */
export function plannedSetsByGroup(
	items: readonly { exerciseId: string; sets: number }[],
	muscles: MuscleMap,
): Partial<Record<Group, number>> {
	const out: Partial<Record<Group, number>> = {};
	for (const it of items) {
		const m = muscles(it.exerciseId);
		if (!m) continue;
		for (const [g, w] of groupWeights(m.primary, m.secondary))
			out[g] = (out[g] ?? 0) + w * it.sets;
	}
	return out;
}

/** Direct (primary-muscle) planned sets per group, the unit targets are written in. */
export function directSetsByGroup(
	items: readonly { exerciseId: string; sets: number }[],
	muscles: MuscleMap,
): Partial<Record<Group, number>> {
	const out: Partial<Record<Group, number>> = {};
	for (const it of items) {
		const m = muscles(it.exerciseId);
		if (!m) continue;
		for (const [g, w] of groupWeights(m.primary, m.secondary))
			if (w === 1) out[g] = (out[g] ?? 0) + it.sets;
	}
	return out;
}

/** Signals for one group over the finished mesocycle. */
export type GroupSignals = {
	/** Average end-of-session soreness check-in (0–3: 0 none, 3 still sore going in). */
	soreness: number | null;
	/** Average pump check-in (0–3). */
	pump: number | null;
	/** Main/secondary lifts of the group whose e1RM trend is flat (§2.2). */
	plateaued: number;
	/** Lifts of the group whose e1RM fell (trend.ts isFalling). */
	regressed: number;
	/** Exercises of the group with missed reps in their last exposure. */
	missedReps: number;
	/** Lower-body volume is capped while running builds (Phase 3; always false for now). */
	runBuild?: boolean;
};

export type VolumeChange = {
	group: Group;
	from: number;
	to: number;
	because: "recovered_and_flat" | "low_pump" | "fatigue" | "hold" | "bounds";
};

/**
 * §8.2 adjust_volume_at_mesocycle_end: +2 when the group's lifts plateaued (or pump is low)
 * and recovery is fine; −2 when two fatigue flags agree; otherwise hold. Bounded 8–20 for
 * major groups.
 */
export function adjustTarget(
	group: Group,
	current: number,
	s: GroupSignals,
): VolumeChange {
	const [lo, hi] = boundsOf(group);
	const clamp = (n: number) => Math.min(hi, Math.max(lo, n));
	if (current <= 0)
		return { group, from: current, to: current, because: "hold" };
	const fatigue =
		(s.soreness != null && s.soreness >= 2.5 ? 1 : 0) +
		(s.regressed > 0 ? 1 : 0) +
		(s.missedReps > 0 ? 1 : 0);
	const recovered = s.soreness == null || s.soreness <= 1.5;
	if (fatigue >= 2)
		return {
			group,
			from: current,
			to: clamp(current - STEP),
			because: "fatigue",
		};
	if (fatigue === 0 && recovered && !s.runBuild) {
		if (s.plateaued > 0)
			return {
				group,
				from: current,
				to: clamp(current + STEP),
				because: "recovered_and_flat",
			};
		if (s.pump != null && s.pump <= 1)
			return {
				group,
				from: current,
				to: clamp(current + STEP),
				because: "low_pump",
			};
	}
	const to = clamp(current);
	return {
		group,
		from: current,
		to,
		because: to === current ? "hold" : "bounds",
	};
}

/** Under target from this share of it down (weekly review and statistics). */
export const UNDER_TARGET = 0.7;

export type HeatLevel = "none" | "low" | "building" | "target" | "high";

/**
 * Heatmap bucket for done sets against the week's target: under half, building, on target
 * (≥ 90 %), or over the 20-set ceiling / 130 % of target.
 */
export function heatLevel(done: number, target: number): HeatLevel {
	if (done <= 0) return "none";
	if (done > BOUNDS.major[1] || (target > 0 && done > target * 1.3))
		return "high";
	if (target <= 0) return "building";
	const r = done / target;
	if (r < 0.5) return "low";
	if (r < 0.9) return "building";
	return "target";
}
