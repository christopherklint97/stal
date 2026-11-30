// Load suggestion for a planned exercise at session start (offline, on the phone).
// e1RM-based load selection: 02 §1.1 and §8.1 load_for (rolling median of the last three
// session-best e1RMs, then the load for the target reps at the target RIR).
import { loadFromE1rm } from "./comeback.ts";
import { smoothedE1rm } from "./e1rm.ts";
import { roundLoad } from "./plates.ts";
import type { GymSettings, LoadType } from "./settings.ts";

/** Largest jump over last session's top working weight (design choice: strength returns
 * quickly after a layoff, but big jumps are what makes the first weeks sore). */
export const MAX_JUMP = 0.1;
/** Reps in reserve the engine plans when a plan row leaves it empty. */
export const DEFAULT_RIR = 2;

export type SuggestInput = {
	repMax: number;
	targetRir: number | null;
	loadType: LoadType;
	/** Session-best e1RMs for this exercise, oldest first. */
	historyE1rms: readonly number[];
	/** Heaviest working weight last time this exercise was done. */
	lastTopKg: number | null;
	/** From the comeback baseline, when there is no history yet. */
	baselineE1rm: number | null;
	loadMultiplier?: number;
};

export type Suggestion = {
	weightKg: number | null;
	source: "history" | "baseline" | "none";
};

export function suggestLoad(
	input: SuggestInput,
	settings: GymSettings,
): Suggestion {
	const fromHistory = smoothedE1rm(input.historyE1rms);
	const base = fromHistory ?? input.baselineE1rm;
	if (
		base == null ||
		input.loadType === "bodyweight" ||
		input.loadType === "band"
	)
		return { weightKg: null, source: "none" };
	let load = loadFromE1rm(
		base,
		input.repMax,
		input.targetRir ?? DEFAULT_RIR,
		input.loadType,
		settings,
		input.loadMultiplier ?? 1,
	);
	if (input.lastTopKg != null && input.lastTopKg > 0) {
		const cap = roundLoad(
			input.lastTopKg * (1 + MAX_JUMP),
			input.loadType,
			settings,
			"down",
		);
		load = Math.min(load, Math.max(cap, input.lastTopKg));
	}
	return {
		weightKg: load,
		source: fromHistory != null ? "history" : "baseline",
	};
}
