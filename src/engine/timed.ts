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
		return {
			seconds: spec.start,
			text: tr({
				en: `First time: ${spec.start} s a set, then 5 s more each time`,
				sv: `Första gången: ${spec.start} s per set, sedan 5 s mer varje gång`,
			}),
		};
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
	return {
		seconds,
		text:
			seconds > shortest
				? tr({
						en: `${seconds} s: 5 s more than your shortest last time (${shortest} s)`,
						sv: `${seconds} s: 5 s mer än ditt kortaste förra gången (${shortest} s)`,
					})
				: tr({
						en: `${seconds} s, as last time`,
						sv: `${seconds} s, som förra gången`,
					}),
	};
}
