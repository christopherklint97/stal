// Logged rows → engine exposures. Shared by the server (replays all history into lift states for
// the bootstrap) and the phone (folds a finished session in offline), so both agree.
import { rirOf } from "#/engine/e1rm.ts";
import {
	advanceLiftState,
	type Exposure,
	emptyLiftState,
	type LiftState,
	type Progression,
} from "#/engine/progression.ts";
import { isTimedSet } from "#/engine/timed.ts";
import type { EntryRow, SetRow } from "./sync-ops.ts";

type EntryLike = Pick<
	EntryRow,
	| "sessionId"
	| "targetSets"
	| "targetRepMin"
	| "targetRepMax"
	| "targetRir"
	| "progression"
>;
type SetLike = Pick<
	SetRow,
	| "setType"
	| "weightKg"
	| "reps"
	| "rpe"
	| "rir"
	| "targetReps"
	| "targetWeightKg"
	| "completedAt"
> & { seconds?: number | null; targetSeconds?: number | null };

const MODES: readonly string[] = [
	"ramp",
	"lp",
	"rpe",
	"double",
	"deload",
	"calibrate",
];

/** One entry's completed sets as an exposure (null when nothing was completed). */
export function exposureOf(
	entry: EntryLike,
	startedAt: number,
	sets: readonly SetLike[],
): Exposure | null {
	// Timed sets (holds, carries) aren't lifting: no exposure for the strength progression.
	// Their RIR is ignored too, even when one was stored.
	const done = sets.filter((s) => s.completedAt != null && !isTimedSet(s));
	if (done.length === 0) return null;
	return {
		sessionId: entry.sessionId,
		at: startedAt,
		mode: MODES.includes(entry.progression ?? "")
			? (entry.progression as Progression)
			: null,
		targetSets: entry.targetSets,
		repMin: entry.targetRepMin,
		repMax: entry.targetRepMax,
		targetRir: entry.targetRir,
		sets: done.map((s) => ({
			setType: s.setType,
			kg: s.weightKg,
			reps: s.reps,
			rir: rirOf({ rir: s.rir, rpe: s.rpe }),
			targetReps: s.targetReps,
			targetKg: s.targetWeightKg,
		})),
	};
}

/** Fold one exercise's exposure into a states map (returns a new map). */
export function foldExposure(
	states: Record<string, LiftState>,
	exerciseId: string,
	e: Exposure | null,
): Record<string, LiftState> {
	if (!e) return states;
	return {
		...states,
		[exerciseId]: advanceLiftState(states[exerciseId] ?? emptyLiftState(), e),
	};
}
