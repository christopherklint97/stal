// Timed exercises: holds (plank, side plank, dead hang, hollow hold) and carries are logged in
// seconds, never as kg × reps, so they stay out of e1RM, records and the strength progression.
// Targets go up by time. Design choice, the same steps the Health & energy ladders use
// (src/engine/health/profile.ts: holds 20–45 s, carries 30–60 s, +5 s): a hold starts at 20 s
// and the next target is 5 s past the shortest hold last time, up to 60 s; carries 30–60 s.
// The comeback ramp-in keeps holds at 30 s or less and carries at 40 s or less, unless they were
// already held longer.

import type { Phase } from "./comeback.ts";
import { BALANCE, LADDERS, MOBILITY } from "./health/ladders.ts";
import { tr } from "./text.ts";

/** Carries in the library that the ladders don't list (loaded walks, timed). */
const CARRIES = ["Farmers_Walk", "Rickshaw_Carry", "Yoke_Walk"];

const ladderRungs = () => [
	...Object.values(LADDERS).flatMap((l) => Object.values(l).flat()),
	...BALANCE,
	...MOBILITY.flat(),
];

/** Exercise ids the ladders hold or carry for time, and the library's carries. */
const TIMED_IDS = new Set<string>([
	...ladderRungs().flatMap((r) => (r && (r.iso || r.carry) ? [r.ex] : [])),
	...CARRIES,
]);
const CARRY_IDS = new Set<string>([
	...ladderRungs().flatMap((r) => (r?.carry ? [r.ex] : [])),
	...CARRIES,
]);

/**
 * Logged in seconds: a hold or carry from the ladders, or a static strength move in the library
 * (its `force` is "static": plank, side bridge, isometric holds). Stretches stay as they are.
 */
export function isTimed(e: {
	id: string;
	category?: string | null;
	force?: string | null;
}): boolean {
	if (TIMED_IDS.has(e.id)) return true;
	return e.force === "static" && e.category !== "stretching";
}

export const HOLD_S = { start: 20, rampTop: 30, top: 60 } as const;
export const CARRY_S = { start: 30, rampTop: 40, top: 60 } as const;
export const TIMED_STEP_S = 5;

/**
 * Seconds to hold (or carry) per set next time, from the seconds held in last session's sets
 * (empty the first time), with a short reason.
 */
export function timedTarget(input: {
	exerciseId: string;
	held: readonly number[];
	phase: Phase | null;
}): { seconds: number; text: string } {
	const spec = CARRY_IDS.has(input.exerciseId) ? CARRY_S : HOLD_S;
	const held = input.held.filter((s) => s > 0);
	if (held.length === 0)
		return { seconds: spec.start, text: timedReasonText(spec.start, null) };
	const shortest = Math.min(...held);
	const top = input.phase === "ramp_in" ? spec.rampTop : spec.top;
	// Never above the cap unless it was already held longer (then that, up to the top).
	const seconds = Math.max(
		spec.start,
		Math.min(
			shortest + TIMED_STEP_S,
			Math.max(top, Math.min(shortest, spec.top)),
		),
	);
	return { seconds, text: timedReasonText(seconds, shortest) };
}

/**
 * Why a hold or carry is set to `seconds` next time: from the shortest hold last time, or the
 * first time (`shortest` null). The logger, Today and "What changed for next time" share it.
 */
export function timedReasonText(
	seconds: number,
	shortest: number | null,
): string {
	if (shortest == null)
		return tr({
			en: `First time: ${seconds} s a set, then 5 s more each time`,
			sv: `Första gången: ${seconds} s per set, sedan 5 s mer varje gång`,
		});
	return seconds > shortest
		? tr({
				en: `${seconds} s: 5 s more than your shortest last time (${shortest} s)`,
				sv: `${seconds} s: 5 s mer än ditt kortaste förra gången (${shortest} s)`,
			})
		: tr({
				en: `${seconds} s, as last time`,
				sv: `${seconds} s, som förra gången`,
			});
}

// --- one answer to "is this timed?" and one way to write it ----------------------------------

type TimedFields = {
	seconds?: number | null;
	targetSeconds?: number | null;
};
type TimedExercise = { timed?: boolean | null } | null | undefined;

/**
 * A timed set: it has seconds held or a seconds target, or its exercise is a hold or carry
 * (isTimed, sent to the phone as `ExerciseSummary.timed`). Timed sets have no kg × reps, no
 * RIR/RPE (a stored one is ignored), no e1RM, records or tonnage. Every screen asks this.
 */
export const isTimedSet = (set: TimedFields, exercise?: TimedExercise) =>
	set.seconds != null || set.targetSeconds != null || exercise?.timed === true;

/**
 * A timed exercise in a workout: planned as one (progression "timed"), a hold or carry in the
 * library, or any of its sets is timed.
 */
export const isTimedEntry = (
	sets: readonly TimedFields[],
	exercise?: TimedExercise,
	entry?: { progression?: string | null } | null,
) =>
	entry?.progression === "timed" ||
	exercise?.timed === true ||
	sets.some((s) => isTimedSet(s));

/**
 * Seconds as shown everywhere: "45 s", and "1:30 min" from 90 s up. Same units in English and
 * Swedish; the locale only picks the words around it.
 */
export function formatSeconds(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	if (s < 90) return tr({ en: `${s} s`, sv: `${s} s` });
	const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
	return tr({ en: `${clock} min`, sv: `${clock} min` });
}

/** A timed prescription: "3 × 30 s". */
export const timedPlanText = (sets: number, seconds: number) =>
	`${sets} × ${formatSeconds(seconds)}`;

/** Seconds held in done working sets (warm-ups and empty sets left out). */
export const heldOf = (
	sets: readonly (TimedFields & { setType?: string })[],
): number[] =>
	sets.flatMap((s) =>
		s.setType !== "warmup" && s.seconds != null && s.seconds > 0
			? [s.seconds]
			: [],
	);

/** Kilograms moved (kg × reps) in working sets; timed sets and warm-ups count nothing. */
export function tonnageOf<
	S extends TimedFields & {
		setType?: string;
		weightKg: number | null;
		reps: number | null;
	},
>(sets: readonly S[], exerciseOf?: (s: S) => TimedExercise): number {
	return sets.reduce(
		(v, s) =>
			s.setType === "warmup" || isTimedSet(s, exerciseOf?.(s))
				? v
				: v + (s.weightKg ?? 0) * (s.reps ?? 0),
		0,
	);
}
