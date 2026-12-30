// Next-session prescriptions from logged performance (02 §1.1, engine spec §8.2). Runs on the
// phone at session start (offline) and on the server (bootstrap, coach tools), from the same
// code so both agree. Every prescription carries a short reason the logger shows next to the
// ghost values, e.g. "+2.5 kg: hit 3×8 at RIR 2".
//
// Modes:
// - ramp:      comeback ramp-in weeks; e1RM-based loads at RPE 6–7 (src/engine/comeback.ts).
//              Bodyweight work with no weight added gets reps at the ramp's RIR instead.
// - lp:        linear progression on main lifts after the ramp. Add load each exposure while
//              every set hits its reps and none is harder than RPE 8.5; after 2 stalls in a row
//              (missed reps, or the same weight too hard twice) switch to rpe (02 §1.1 recommended defaults; ACSM 2009 / NSCA [W]).
// - rpe:       a top set at target reps @ RIR from the smoothed e1RM, then back-off sets at −10 %
//              (Helms et al. 2018 pattern [M]; back-off % is a coaching model [W]; §8.2).
// - double:    hypertrophy and accessories: raise reps to the top of the range, then add load and
//              drop to the bottom (Plotkin et al. 2022 [M]; the rule itself is a coaching model
//              [W]; §8.2 DOUBLE).
// - deload:    half the sets, ~95 % load, RIR ≥ 3 (02 §2.4 volume deload, §8.4 DELOAD_FORMATS).
// - calibrate: no history and no baseline: find a weight at the target effort. The ghost load is
//              a conservative estimate from related lifts the lifter has logged, or the lightest
//              load the equipment makes (src/engine/estimate.ts); ramp-in and deload weeks with
//              no history use it the same way.

import { loadFromE1rm, type Role } from "./comeback.ts";
import {
	ASSUMED_RIR_MAX,
	type EffectiveRir,
	e1rm,
	effectiveRir,
	prescriptionE1rm,
	rirOf,
	round1,
	smoothedE1rm,
} from "./e1rm.ts";
import { ESTIMATE_MIN_RIR } from "./estimate.ts";
import { loadStep, minLoad, roundLoad } from "./plates.ts";
import {
	READINESS_LOAD_FACTOR,
	READINESS_MAX_SET_CUT,
	type ReadinessLevel,
} from "./readiness.ts";
import { addedKg, type GymSettings, type LoadType } from "./settings.ts";
import { DEFAULT_RIR, MAX_JUMP, suggestLoad } from "./suggest.ts";
import { num, tr } from "./text.ts";
import { timedReasonText } from "./timed.ts";
import type { Point } from "./trend.ts";

export type Progression =
	"ramp" | "lp" | "rpe" | "double" | "deload" | "calibrate";

export type ExposureSet = {
	setType: string;
	kg: number | null;
	reps: number | null;
	rir: number | null;
	targetReps: number | null;
	targetKg: number | null;
};

/** One session's work on one exercise (completed sets only), with what was planned. */
export type Exposure = {
	sessionId: string;
	at: number;
	mode: Progression | null;
	targetSets: number | null;
	repMin: number | null;
	repMax: number | null;
	targetRir: number | null;
	sets: ExposureSet[];
};

/** Per exercise: LP stalls so far and the recent exposures (oldest first). */
export type LiftState = { stalls: number; exposures: Exposure[] };

/** Exposures kept per exercise: 6 weeks at 2–3×/week covers the plateau window. */
export const KEEP_EXPOSURES = 16;
/** 02 §1.1: after 2 stalls on a lift, switch it to RPE/e1RM mode. */
export const LP_MAX_STALLS = 2;
/** 02 §1.1: add load while the top set is ≤ RPE 8.5, i.e. ≥ 1.5 reps in reserve. */
export const LP_MIN_TOP_RIR = 1.5;
/** 02 §1.1: e.g. +2.5 kg upper, +5 kg lower per exposure. */
export const LP_INCREMENT = { upper: 2.5, lower: 5 } as const;
/** 02 §1.1: back-off sets at −8 to −12 % of the top set; −10 % as in §8.2. */
export const BACKOFF_FACTOR = 0.9;
/** §8.2 DOUBLE: load step is the larger of the equipment step and 2.5 % of the load. */
export const DP_MIN_PCT = 0.025;
/** 02 §2.4 volume deload. */
export const DELOAD_SETS = 0.5;
export const DELOAD_LOAD = 0.95;
export const DELOAD_MIN_RIR = 3;
/**
 * Only a recent exposure is read generously (assumed effort, the no-surprise floor): after about
 * three weeks away the lifter may have lost strength, and the comeback ramp exists for exactly
 * that (design choice). Older ones, and any from before the comeback ramp started, are read
 * from the logged effort only.
 */
export const TRUST_MAX_AGE_MS = 21 * 86_400_000;

/** Exposures from this moment on are read generously (TRUST_MAX_AGE_MS, the ramp start). */
export const trustedSince = (
	input: Pick<PrescribeInput, "now" | "rampStartAt">,
) => Math.max(input.now - TRUST_MAX_AGE_MS, input.rampStartAt ?? -Infinity);
/** Reps in reserve a proven load may miss the next target by (proven): half a rep is a rating step. */
export const PROVEN_RIR_SLACK = 0.5;
/**
 * A proven session whose e1RM is this many times the best of all the others is read as a typo
 * (160 for 60), not as strength (design choice: one plate more on a light machine or dumbbell gives about 1.35).
 */
export const PROVEN_MAX_LEAP = 1.4;
/** A set at this many reps in reserve or fewer shows what the lifter can do, not just did. */
export const NEAR_FAILURE_RIR = 1;
/**
 * Up to here a rating is a number; "4 or more" only says it was easy. A session rated like this
 * argues against a proven load when its e1RM is below this share of what that load takes
 * (design choice: a rep's rating error is about 3 %).
 */
export const TELLING_RIR = 3;
export const CLEARLY_LESS = 0.9;
/** A load this close to the ghost counts as the ghost (float rounding, not a change by hand). */
export const LOAD_TOLERANCE_KG = 0.25;

export const emptyLiftState = (): LiftState => ({ stalls: 0, exposures: [] });

export const working = (e: Exposure) =>
	e.sets.filter((s) => s.setType !== "warmup" && s.reps != null);

/** Lowest logged reps in reserve among the working sets (the hardest set), if any. */
export function hardestRir(sets: readonly ExposureSet[]): number | null {
	const rirs = sets.map((s) => s.rir).filter((r): r is number => r != null);
	return rirs.length ? Math.min(...rirs) : null;
}

/** Every planned set done at its reps, however hard. */
function lpRepsDone(e: Exposure): boolean {
	const work = working(e);
	return (
		work.length > 0 &&
		work.length >= (e.targetSets ?? 1) &&
		work.every((s) => (s.reps ?? 0) >= (s.targetReps ?? e.repMax ?? 0))
	);
}

/** LP target met: every planned set done at its reps, none harder than RPE 8.5. */
export function lpMet(e: Exposure): boolean {
	const rir = hardestRir(working(e));
	return lpRepsDone(e) && (rir == null || rir >= LP_MIN_TOP_RIR);
}

/**
 * Stalls in a row after this LP session. A met target clears them. Missed reps or sets are a
 * stall. All reps done but too hard only repeats the weight; it is a stall when the same weight
 * was already repeated for that, or the lift would be held there for good.
 */
function lpStalls(state: LiftState, e: Exposure): number {
	if (e.mode !== "lp") return state.stalls;
	// Switched to RPE mode already: an LP session from a routine doesn't undo that.
	if (state.stalls >= LP_MAX_STALLS) return state.stalls;
	if (lpMet(e)) return 0;
	const prev = state.exposures.filter((x) => x.mode === "lp").at(-1);
	const stuck =
		prev != null &&
		lpRepsDone(prev) &&
		!lpMet(prev) &&
		Math.abs((topKg(prev) ?? 0) - (topKg(e) ?? 0)) <= LOAD_TOLERANCE_KG;
	return lpRepsDone(e) && !stuck ? state.stalls : state.stalls + 1;
}

/** Fold one more exposure into the state (server replays all; the phone adds one on finish). */
export function advanceLiftState(state: LiftState, e: Exposure): LiftState {
	if (working(e).length === 0) return state;
	return {
		stalls: lpStalls(state, e),
		exposures: [...state.exposures, e]
			.sort((a, b) => a.at - b.at)
			.slice(-KEEP_EXPOSURES),
	};
}

/** The straight working sets of an exposure (no failure, AMRAP or drop sets). */
const straight = (e: Exposure) =>
	working(e).filter((s) => s.setType === "working");

/** Loaded past its ghost (beyond LOAD_TOLERANCE_KG): raised by hand. */
const aboveGhost = (s: ExposureSet) =>
	s.targetKg != null && s.kg != null && s.kg > s.targetKg + LOAD_TOLERANCE_KG;

/**
 * Some straight set was loaded past its ghost. Raising one set's load carries it down to the
 * later sets' ghosts (src/lib/workout.ts updateSet), so those look as planned when they weren't:
 * the whole exposure counts as raised by hand. Nobody planned it, so nothing is assumed about
 * its effort and it isn't "done as prescribed".
 */
export const raisedByHand = (e: Exposure) => straight(e).some(aboveGhost);

/**
 * Reps in reserve the engine prescribes from, for a logged set:
 * - failure and AMRAP sets: 0 (taken as far as they go);
 * - a straight working set at its ghost load, in an exposure not raised by hand: the logged
 *   rating, else the exposure's target RIR when it hit its target reps (the plan's rep floor
 *   without one), else 0 (src/engine/e1rm.ts effectiveRir);
 * - anything else (no ghost load, a load raised by hand, a drop set, an exposure that isn't
 *   recent): the logged rating, else plain Epley. A load the lifter picked says nothing about
 *   how hard it was meant to be.
 * Plateau, trend and record checks never use this: they read the logged rating only.
 */
export function exposureSetRir(
	e: Exposure,
	s: ExposureSet,
	/** False for an exposure too old to assume anything about (trustedSince). */
	trusted = true,
): EffectiveRir {
	if (s.setType === "failure" || s.setType === "amrap")
		return { rir: 0, source: "none" };
	if (
		!trusted ||
		s.setType !== "working" ||
		s.targetKg == null ||
		raisedByHand(e)
	)
		return { rir: s.rir, source: s.rir == null ? "none" : "logged" };
	return effectiveRir(
		{ reps: s.reps, rir: s.rir },
		{ rir: e.targetRir, reps: s.targetReps ?? e.repMin },
	);
}

/**
 * Session-best e1RM per exposure (warm-ups never count), from the logged ratings only: rated
 * sets at their RIR, unrated ones as plain Epley. This is the honest reading plateau, deload
 * and trend checks, the coach and the review use, the same as stored e1RMs and records.
 * `forPrescription` (`since`: trustedSince): the engine's reading for the next load instead.
 * Unrated straight sets done as planned in a recent exposure count at the planned RIR
 * (exposureSetRir), drop sets are left out, and reps + RIR past the Epley cap count as the cap
 * (prescriptionE1rm), so high-rep and rated sets still give a load.
 */
export function e1rmPoints(
	state: LiftState | undefined,
	forPrescription?: { since: number },
): Point[] {
	return (state?.exposures ?? []).flatMap((e) => {
		const trusted = forPrescription != null && e.at >= forPrescription.since;
		const sets = forPrescription
			? working(e).filter((s) => s.setType !== "drop")
			: working(e);
		const best = sets.reduce<number | null>((m, s) => {
			const v = forPrescription
				? prescriptionE1rm(s.kg, s.reps, exposureSetRir(e, s, trusted).rir)
				: e1rm(s.kg, s.reps, s.rir);
			return v == null ? m : Math.max(m ?? 0, v);
		}, null);
		return best == null ? [] : [{ at: e.at, e1rm: round1(best) }];
	});
}

/** Extra lines after a reason, so the next load never changes without saying why. */
export type ReasonNote =
	/**
	 * Last time's sets had no effort rating: what the engine assumed instead. `rir` is the value
	 * used, `planned` the plan's (they differ when 12 reps + reserve capped it).
	 */
	| { code: "assumed_rir"; rir: number; planned: number; met: boolean }
	/** Last time's sets were all done as planned: not lighter for the same reps. */
	| { code: "held"; kg: number }
	/** This load was lifted for these reps with enough in reserve, on this or another day (proven). */
	| { code: "proven"; kg: number; reps: number; rir: number }
	/** The rep target rose, so the load is lighter than last time. */
	| { code: "more_reps"; from: number; to: number };

export type Reason = ReasonCode & { notes?: ReasonNote[] };

type ReasonCode =
	| { code: "planned_load" }
	| { code: "ramp"; e1rm: number | null; reps: number; rir: number }
	| { code: "calibrate"; reps: number; rir: number }
	| { code: "from_e1rm"; e1rm: number; reps: number; rir: number }
	| {
			code: "lp_add";
			addKg: number;
			sets: number;
			reps: number;
			rir: number | null;
	  }
	/** `short` reps or `sets` missing; with neither, the hardest set was past LP_MIN_TOP_RIR. */
	| { code: "lp_repeat"; short: number; missingSets?: number; stalls: number }
	| {
			code: "lp_to_rpe";
			stalls: number;
			e1rm: number;
			reps: number;
			rir: number;
	  }
	| { code: "rpe_top"; e1rm: number; reps: number; rir: number }
	| {
			code: "dp_add_load";
			addKg: number;
			sets: number;
			reps: number;
			rir: number | null;
	  }
	/** `same`: too hard last time for more reps or more weight. */
	| { code: "dp_add_reps"; reps: number[]; same?: boolean }
	| { code: "dp_hold"; dropped: number }
	/** `bodyweight`: bodyweight alone, so no load to lighten. */
	| { code: "deload"; kind: "planned" | "reactive"; bodyweight?: boolean }
	/**
	 * Bodyweight alone: reps per set. In a ramp-in week (`rir` set) the ramp's effort goes with
	 * them, never "pick a weight".
	 */
	| { code: "bodyweight"; reps: number[]; rir?: number }
	/**
	 * A hold or carry (src/engine/timed.ts): `seconds` per set next time, from the shortest hold
	 * last time (`shortest`; null the first time). Only in "What changed for next time".
	 */
	| { code: "timed"; seconds: number; shortest: number | null }
	/** No history: a load estimated from a related lift, or the lightest load (`from` null). */
	| {
			code: "estimate";
			/** Source lift id and name; null = nothing related, the lightest load. */
			fromId: string | null;
			from: string | null;
			fromE1rm: number | null;
			factor: number | null;
			perDumbbell: boolean;
			reps: number;
			rir: number;
	  };

export type Prescription = {
	mode: Progression;
	/** Ghost values per working set, in order. */
	sets: { kg: number | null; reps: number }[];
	reason: Reason;
	/** Readiness trimmed this prescription (−1 set and/or −5 % load). */
	readiness: { setsCut: number; loadFactor: number } | null;
	text: string;
};

/**
 * Starting point for an exercise with no history and no baseline (src/engine/estimate.ts):
 * a conservative e1RM from a related lift, or `e1rm: null` when nothing related is logged.
 */
export type StartEstimate =
	| {
			e1rm: number;
			from: { id: string; name: string };
			fromE1rm: number;
			factor: number;
			/** Never above this load (the source's working load, scaled), kg. */
			maxKg?: number | null;
	  }
	| { e1rm: null; from: null };

export type PrescribeInput = {
	plan: {
		sets: number;
		repMin: number;
		repMax: number;
		targetRir: number | null;
		targetLoadKg: number | null;
		role: Role;
	};
	loadType: LoadType;
	/** Lower-body lift: bigger LP steps (02 §1.1). */
	lowerBody: boolean;
	/** Programme phase of the week; null for a plain routine (treated like a build week). */
	phase: "ramp_in" | "build" | "deload" | null;
	/** A reactive deload this week: the plan's sets are not halved yet. */
	reactiveDeload?: boolean;
	loadMultiplier?: number;
	state: LiftState | undefined;
	baselineE1rm: number | null;
	readiness?: ReadinessLevel | null;
	settings: GymSettings;
	/** Only for an exercise with no history at all; ignored once anything is logged. */
	estimate?: StartEstimate | null;
	/** The health goal: a load already lifted never raises the plan (proven). */
	healthGoal?: boolean;
	/** When the prescription is made (ms): the floor ignores older exposures. */
	now: number;
	/** When the comeback ramp started (ms): the programme start, if it opens with ramp-in weeks. */
	rampStartAt?: number | null;
};

const kgText = (n: number) => num(Number(n.toFixed(2)));
const rirText = (r: number | null) =>
	r == null ? "" : tr({ en: ` at RIR ${r}`, sv: ` på RIR ${num(r)}` });

/** One note as text. */
export function noteText(n: ReasonNote): string {
	switch (n.code) {
		case "assumed_rir":
			if (n.met && n.rir < n.planned)
				return tr({
					en: `No effort rating: counted as ${n.rir} reps in reserve (an estimate counts at most 12 reps)`,
					sv: `Ingen ansträngning angiven: räknade som ${num(n.rir)} reps kvar (en uppskattning räknar högst 12 reps)`,
				});
			return n.met
				? tr({
						en: `No effort rating: assumed about ${n.rir} reps in reserve as planned`,
						sv: `Ingen ansträngning angiven: räknade med ungefär ${num(n.rir)} reps kvar enligt planen`,
					})
				: tr({
						en: "No effort rating and reps short: assumed close to failure",
						sv: "Ingen ansträngning angiven och reps under målet: räknade med nära max",
					});
		case "held":
			return tr({
				en: `kept at ${kgText(n.kg)} kg: every set done as planned last time`,
				sv: `behåller ${kgText(n.kg)} kg: alla set gjordes som planerat förra gången`,
			});
		case "proven":
			return tr({
				en: `You did ${kgText(n.kg)} kg × ${n.reps} with ${n.rir} ${n.rir === 1 ? "rep" : "reps"} in reserve recently`,
				sv: `Du klarade ${kgText(n.kg)} kg × ${n.reps} med ${num(n.rir)} reps kvar nyligen`,
			});
		case "more_reps":
			return tr({
				en: `More reps next time (${n.to} vs ${n.from}), so slightly lighter`,
				sv: `Fler reps nästa gång (${n.to} mot ${n.from}), därför lite lättare`,
			});
	}
}

/** The reason as the short line the logger and the coach show. */
export function reasonText(r: Reason): string {
	const notes = (r.notes ?? []).map((n) => ` · ${noteText(n)}`).join("");
	return reasonBody(r) + notes;
}

/** The load comes from sets already done, not from the e1RM. */
const held = (r: Reason) =>
	r.notes?.some((n) => n.code === "held" || n.code === "proven") ?? false;

function reasonBody(r: Reason): string {
	switch (r.code) {
		case "planned_load":
			return tr({
				en: "Load fixed in the routine",
				sv: "Vikten är låst i rutinen",
			});
		case "ramp":
			// Held at last time's load: the e1RM didn't set it, so don't quote it.
			if (held(r))
				return tr({
					en: `Ramp-in: ${r.reps} reps at RIR ${r.rir}`,
					sv: `Upptrappning: ${r.reps} reps på RIR ${num(r.rir)}`,
				});
			return r.e1rm != null
				? tr({
						en: `Ramp-in: ${r.reps} reps at RIR ${r.rir} from e1RM ${kgText(r.e1rm)} kg`,
						sv: `Upptrappning: ${r.reps} reps på RIR ${num(r.rir)} utifrån e1RM ${kgText(r.e1rm)} kg`,
					})
				: tr({
						en: `Ramp-in: pick a weight for ${r.reps} reps at RIR ${r.rir}`,
						sv: `Upptrappning: välj en vikt för ${r.reps} reps på RIR ${num(r.rir)}`,
					});
		case "calibrate":
			return tr({
				en: `First time: pick a weight for ${r.reps} reps at RIR ${r.rir}`,
				sv: `Första gången: välj en vikt för ${r.reps} reps på RIR ${num(r.rir)}`,
			});
		case "from_e1rm":
			if (held(r))
				return tr({
					en: `${r.reps} reps at RIR ${r.rir}`,
					sv: `${r.reps} reps på RIR ${num(r.rir)}`,
				});
			return tr({
				en: `${r.reps} reps at RIR ${r.rir} from e1RM ${kgText(r.e1rm)} kg`,
				sv: `${r.reps} reps på RIR ${num(r.rir)} utifrån e1RM ${kgText(r.e1rm)} kg`,
			});
		case "lp_add":
		case "dp_add_load":
			return tr({
				en: `+${kgText(r.addKg)} kg: hit ${r.sets}×${r.reps}${rirText(r.rir)}`,
				sv: `+${kgText(r.addKg)} kg: klarade ${r.sets}×${r.reps}${rirText(r.rir)}`,
			});
		case "lp_repeat": {
			const why =
				r.short > 0
					? tr({
							en: `${r.short} ${r.short === 1 ? "rep" : "reps"} short last time`,
							sv: `${r.short} ${r.short === 1 ? "rep" : "reps"} kvar till målet förra gången`,
						})
					: r.missingSets
						? tr({
								en: `${r.missingSets} ${r.missingSets === 1 ? "set" : "sets"} short last time`,
								sv: `${r.missingSets} set kvar till målet förra gången`,
							})
						: tr({
								en: "all reps done, but the hardest set was close to failure",
								sv: "alla reps klara, men det tyngsta setet var nära max",
							});
			const stall =
				r.stalls > 0
					? tr({
							en: ` (stall ${r.stalls} of ${LP_MAX_STALLS})`,
							sv: ` (stopp ${r.stalls} av ${LP_MAX_STALLS})`,
						})
					: "";
			return tr({ en: "Same weight: ", sv: "Samma vikt: " }) + why + stall;
		}
		case "lp_to_rpe":
			return tr({
				en: `${r.stalls} stalls: now a top set of ${r.reps} at RIR ${r.rir}, then back-offs −10 %`,
				sv: `${r.stalls} stopp: nu ett toppset på ${r.reps} på RIR ${num(r.rir)}, sedan back-off-set −10 %`,
			});
		case "rpe_top":
			// A load already lifted set it, not the e1RM.
			if (held(r))
				return tr({
					en: `Top set ${r.reps} at RIR ${r.rir}; back-offs −10 %`,
					sv: `Toppset ${r.reps} på RIR ${num(r.rir)}; back-off-set −10 %`,
				});
			return tr({
				en: `Top set ${r.reps} at RIR ${r.rir} from e1RM ${kgText(r.e1rm)} kg; back-offs −10 %`,
				sv: `Toppset ${r.reps} på RIR ${num(r.rir)} utifrån e1RM ${kgText(r.e1rm)} kg; back-off-set −10 %`,
			});
		case "dp_add_reps":
			// Raised to a load another day proved: not last time's weight.
			if (held(r))
				return tr({
					en: `Aim for ${r.reps.join(", ")} reps`,
					sv: `Sikta på ${r.reps.join(", ")} reps`,
				});
			if (r.same)
				return tr({
					en: `Same weight and reps, last time was hard enough: aim for ${r.reps.join(", ")}`,
					sv: `Samma vikt och reps, förra gången var tung nog: sikta på ${r.reps.join(", ")}`,
				});
			return tr({
				en: `Same weight, one more rep: aim for ${r.reps.join(", ")}`,
				sv: `Samma vikt, en rep till: sikta på ${r.reps.join(", ")}`,
			});
		case "dp_hold":
			return tr({
				en: `Same weight: ${r.dropped} fewer reps than the time before`,
				sv: `Samma vikt: ${r.dropped} färre reps än gången innan`,
			});
		case "deload":
			if (r.bodyweight)
				return r.kind === "reactive"
					? tr({
							en: "Deload (signals agreed): half the sets at bodyweight, RIR 3+",
							sv: "Deload (signalerna är överens): halva seten med kroppsvikt, RIR 3+",
						})
					: tr({
							en: "Planned deload: half the sets at bodyweight, RIR 3+",
							sv: "Planerad deload: halva seten med kroppsvikt, RIR 3+",
						});
			return r.kind === "reactive"
				? tr({
						en: "Deload (signals agreed): half the sets, 95 % load, RIR 3+",
						sv: "Deload (signalerna är överens): halva seten, 95 % vikt, RIR 3+",
					})
				: tr({
						en: "Planned deload: half the sets, 95 % load, RIR 3+",
						sv: "Planerad deload: halva seten, 95 % vikt, RIR 3+",
					});
		case "bodyweight": {
			if (r.rir != null) {
				const reps = r.reps.every((n) => n === r.reps[0])
					? String(r.reps[0])
					: r.reps.join(", ");
				return tr({
					en: `Ramp-in: ${reps} reps at RIR ${r.rir}, bodyweight`,
					sv: `Upptrappning: ${reps} reps på RIR ${num(r.rir)}, kroppsvikt`,
				});
			}
			return tr({
				en: `Bodyweight: aim for ${r.reps.join(", ")}`,
				sv: `Kroppsvikt: sikta på ${r.reps.join(", ")}`,
			});
		}
		case "timed":
			return timedReasonText(r.seconds, r.shortest);
		case "estimate":
			if (r.from == null || r.fromE1rm == null || r.factor == null)
				return tr({
					en: `First time, nothing related logged: start at the lightest load and work up to ${r.reps} reps at RIR ${r.rir}`,
					sv: `Första gången, inget liknande loggat: börja på lättaste vikten och arbeta upp dig till ${r.reps} reps på RIR ${num(r.rir)}`,
				});
			return tr({
				en: `Estimate from ${r.from} (e1RM ${kgText(r.fromE1rm)} kg × ${r.factor.toFixed(2)}${r.perDumbbell ? ", per dumbbell" : ""}): ${r.reps} reps at RIR ${r.rir}, kept light. Your first session calibrates it.`,
				sv: `Uppskattad från ${r.from} (e1RM ${kgText(r.fromE1rm)} kg × ${num(r.factor.toFixed(2))}${r.perDumbbell ? ", per hantel" : ""}): ${r.reps} reps på RIR ${num(r.rir)}, i underkant. Första passet kalibrerar.`,
			});
	}
}

function finish(
	input: PrescribeInput,
	mode: Progression,
	sets: { kg: number | null; reps: number }[],
	reason: Reason,
): Prescription {
	let out = sets;
	let readiness: Prescription["readiness"] = null;
	// Readiness may only take away: at most one set and 5 % load, rounded down (§8.2).
	if (input.readiness === "low" && mode !== "deload") {
		const setsCut = out.length > 1 ? READINESS_MAX_SET_CUT : 0;
		out = out.slice(0, out.length - setsCut).map((s) => ({
			...s,
			kg:
				s.kg == null
					? null
					: Math.min(
							s.kg,
							roundLoad(
								s.kg * READINESS_LOAD_FACTOR,
								input.loadType,
								input.settings,
								"down",
							),
						),
		}));
		readiness = { setsCut, loadFactor: READINESS_LOAD_FACTOR };
	}
	let text = reasonText(reason);
	if (readiness)
		text += readiness.setsCut
			? tr({
					en: " · low readiness: −1 set, −5 %",
					sv: " · låg dagsform: −1 set, −5 %",
				})
			: tr({ en: " · low readiness: −5 %", sv: " · låg dagsform: −5 %" });
	return { mode, sets: out, reason, readiness, text };
}

const repeat = (n: number, kg: number | null, reps: number) =>
	Array.from({ length: Math.max(1, n) }, () => ({ kg, reps }));

/** Last exposure that wasn't a deload, preferably with the same rep range. */
function lastComparable(
	state: LiftState | undefined,
	repMin: number,
	repMax: number,
): Exposure | null {
	const xs = (state?.exposures ?? []).filter(
		(e) => e.mode !== "deload" && working(e).length > 0,
	);
	const same = xs.filter((e) => e.repMin === repMin && e.repMax === repMax);
	return same.at(-1) ?? xs.at(-1) ?? null;
}

const topKg = (e: Exposure) =>
	working(e).reduce<number | null>(
		(m, s) => (s.kg == null ? m : Math.max(m ?? 0, s.kg)),
		null,
	);

/** Round up to the next load the equipment can make, strictly above `from`. */
function stepUp(
	from: number,
	add: number,
	type: LoadType,
	settings: GymSettings,
): number {
	const target = roundLoad(from + add, type, settings, "nearest");
	return target > from + 1e-9
		? target
		: roundLoad(from + loadStep(type, settings), type, settings, "nearest");
}

/**
 * The exposure was done as prescribed: every planned set done as a straight set at its target
 * reps (the plan's rep floor without one), none raised past its ghost load, and no logged rating
 * more than one rep harder than planned (DEFAULT_RIR when the plan had no target RIR). Failure,
 * AMRAP and drop sets don't count towards it. A set with no ghost load (picked by the lifter) has
 * nothing to be raised past.
 */
export function doneAsPrescribed(e: Exposure): boolean {
	const work = straight(e);
	if (work.length === 0 || work.length < (e.targetSets ?? 1)) return false;
	if (raisedByHand(e)) return false;
	if (!work.every((s) => (s.reps ?? 0) >= (s.targetReps ?? e.repMin ?? 0)))
		return false;
	const hardest = hardestRir(work);
	return hardest == null || hardest >= (e.targetRir ?? DEFAULT_RIR) - 1;
}

/**
 * The reps the floor holds a load for: the fewest any straight set did (they're all at least
 * the target when done as prescribed, but a free session's target is the top of its range).
 */
function floorReps(e: Exposure): number | null {
	const reps = straight(e).flatMap((s) => (s.reps == null ? [] : [s.reps]));
	return reps.length ? Math.min(...reps) : null;
}

/** Lightest straight working set: the load the floor holds (a pyramid is held at its base). */
const floorKg = (e: Exposure) =>
	straight(e).reduce<number | null>(
		(m, s) =>
			s.kg == null ? m : Math.min(m ?? Number.POSITIVE_INFINITY, s.kg),
		null,
	);

/** What the engine assumed for last time's unrated sets, as a note (null if all were rated). */
function assumedNote(
	input: PrescribeInput,
	e: Exposure | null,
): ReasonNote | null {
	if (!e || e.targetRir == null || e.at < trustedSince(input)) return null;
	const read = working(e).map((s) => exposureSetRir(e, s));
	const met = read.filter((r) => r.source === "assumed_met");
	const missed = read.some((r) => r.source === "assumed_missed");
	if (met.length === 0 && !missed) return null;
	const planned = Math.min(Math.max(0, e.targetRir), ASSUMED_RIR_MAX);
	return {
		code: "assumed_rir",
		// The value actually used: the lowest any set got (12 reps + reserve can cap it).
		rir: met.length ? Math.min(...met.map((r) => r.rir ?? 0)) : 0,
		planned,
		met: !missed,
	};
}

function withNotes(
	reason: Reason,
	...notes: (ReasonNote | null | undefined)[]
): Reason {
	const all = [...(reason.notes ?? []), ...notes.filter((n) => n != null)];
	return all.length ? { ...reason, notes: all } : reason;
}

const median = (xs: readonly number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * The heaviest load the lifter recently (trustedSince) lifted for at least `reps` with about
 * `rir` in reserve or more: every planned set done and rated, the lightest straight set's load,
 * the sets' median rating (the last set is always the hardest). It counts from every session with
 * the lift, whatever its rep range. A programme alternates heavy and light days, and the e1RM
 * (a median, and capped at 12 reps to failure) then reads the light ones, which are light because
 * the engine said so: without this the heavy day was planned below what the light day lifted, and
 * a rated 15-rep lift got lighter every week.
 * Not when:
 * - a set was more than a rep harder than asked, or the session had two sets fewer than planned now;
 * - a later session showed less strength (showsLess) or was made lighter by hand;
 * - no other session comes near it: most likely a typo (PROVEN_MAX_LEAP).
 */
function proven(
	input: PrescribeInput,
	reps: number,
	rir: number,
): { kg: number; reps: number; rir: number } | null {
	if (input.healthGoal || (input.loadMultiplier ?? 1) < 1) return null;
	const since = trustedSince(input);
	const all = (input.state?.exposures ?? []).filter((e) => e.mode !== "deload");
	const xs = all.filter((e) => e.at >= since);
	const minSets = (e: Exposure) =>
		Math.max(1, e.targetSets ?? 1, input.plan.sets - 1);
	let best: { kg: number; reps: number; rir: number } | null = null;
	xs.forEach((e, i) => {
		const sets = straight(e);
		const kg = floorKg(e);
		const done = floorReps(e);
		const rated = sets.flatMap((s) => (s.rir == null ? [] : [s.rir]));
		if (kg == null || kg <= 0 || done == null || done < reps) return;
		if (sets.length < minSets(e) || rated.length < sets.length) return;
		const reserve = median(rated);
		if (reserve < rir - PROVEN_RIR_SLACK || Math.min(...rated) < rir - 1)
			return;
		if (best && kg < best.kg) return;
		// Older sessions only when there is nothing newer to compare with.
		const near = xs.length > 1 ? xs : all;
		const others = near.filter((x) => x !== e).map(capacity);
		if (
			others.length > 0 &&
			(capacity(e) ?? 0) > PROVEN_MAX_LEAP * Math.max(...others)
		)
			return;
		if (xs.slice(i + 1).some((later) => showsLess(later, kg, reps, rir)))
			return;
		// Shown in the note: down to a half rep, the finest rating there is.
		best = { kg, reps: done, rir: Math.floor(reserve * 2) / 2 };
	});
	return best;
}

/** Epley without the cap on reps: only for comparing sessions with each other. */
const epley = (kg: number, repsToFailure: number) =>
	kg * (1 + repsToFailure / 30);

/** Best e1RM of a session as rated (failure and AMRAP sets at 0), 0 without a load. */
const capacity = (e: Exposure) =>
	Math.max(
		0,
		...working(e).map((s) =>
			s.setType === "drop" || s.kg == null
				? 0
				: epley(s.kg, (s.reps ?? 0) + (exposureSetRir(e, s).rir ?? 0)),
		),
	);

/**
 * A later session that argues against `kg` × `reps` at `rir`: worse at that load or a lighter
 * one; missed reps or a set near failure in a session that falls short of it, or honest ratings
 * in one that falls clearly short; or a load the lifter took below the plan. An easy light day
 * says nothing: it was light because the plan said so.
 */
function showsLess(
	later: Exposure,
	kg: number,
	reps: number,
	rir: number,
): boolean {
	const sets = working(later).filter((s) => s.setType !== "drop");
	const read = sets.map((s) => ({ s, rir: exposureSetRir(later, s).rir }));
	const needed = reps + rir - PROVEN_RIR_SLACK;
	const worse = read.some(
		({ s, rir: r }) =>
			s.kg != null &&
			s.reps != null &&
			s.kg <= kg + LOAD_TOLERANCE_KG &&
			(r != null
				? s.reps + r < needed && r <= rir
				: s.reps < Math.min(reps, s.targetReps ?? reps)),
	);
	const spent = read.some(
		({ s, rir: r }) =>
			(s.reps ?? 0) < (s.targetReps ?? 0) ||
			(r != null && r <= NEAR_FAILURE_RIR),
	);
	const telling = read.some(({ rir: r }) => r != null && r <= TELLING_RIR);
	const share = spent ? 1 : telling ? CLEARLY_LESS : 0;
	const eased = straight(later).some(
		(s) =>
			s.kg != null &&
			s.targetKg != null &&
			s.kg < Math.min(s.targetKg, kg) - LOAD_TOLERANCE_KG,
	);
	return worse || eased || capacity(later) < share * epley(kg, needed);
}

/** `kg`, or the proven load for these reps when that is heavier, with the note that says so. */
function atLeastProven(
	input: PrescribeInput,
	kg: number | null,
	reps: number,
	rir: number,
): { kg: number | null; note: ReasonNote | null } {
	const { loadType } = input;
	if (loadType === "bodyweight" || loadType === "band")
		return { kg, note: null };
	const p = proven(input, reps, rir);
	return p && p.kg > (kg ?? 0) + LOAD_TOLERANCE_KG
		? {
				kg: p.kg,
				note: { code: "proven", ...p },
			}
		: { kg, note: null };
}

/**
 * No-surprise rule for e1RM-based loads (ramp-in, the first LP load, RPE top sets). After a
 * session done exactly as prescribed with at least one set left unrated, the next load for no
 * more reps than the fewest done is never below the lightest straight load just done: the
 * effort behind the e1RM may be read conservatively, but the lifter just showed that load is
 * right. The floor only holds; it never raises a load past one already done. A rated load that
 * was easy enough holds too (proven). Not when:
 * - every set was rated and harder than that: the ratings drive the load (autoregulation);
 * - the plan eases off (a higher target RIR than last time, a load multiplier below 1; deloads
 *   never get here);
 * - the last exposure is older than TRUST_MAX_AGE_MS or from before the comeback ramp
 *   started (trustedSince): strength may have dropped since.
 * When the rep target rises, a lighter load is expected, and the note says so.
 */
function guardLoad(
	input: PrescribeInput,
	kg: number | null,
	reps: number,
	rir: number,
): { kg: number | null; notes: ReasonNote[] } {
	const shown = atLeastProven(input, kg, reps, rir);
	return shown.note
		? { kg: shown.kg, notes: [shown.note] }
		: holdLast(input, kg, reps, rir);
}

/** The floor for a session with unrated sets (guardLoad). */
function holdLast(
	input: PrescribeInput,
	kg: number | null,
	reps: number,
	rir: number,
): { kg: number | null; notes: ReasonNote[] } {
	const { loadType, plan } = input;
	if (loadType === "bodyweight" || loadType === "band")
		return { kg, notes: [] };
	const last = lastComparable(input.state, plan.repMin, plan.repMax);
	const lastKg = last ? floorKg(last) : null;
	const target = last ? floorReps(last) : null;
	if (!last || lastKg == null || target == null) return { kg, notes: [] };
	if (last.at < trustedSince(input)) return { kg, notes: [] };
	if (reps > target)
		return {
			kg,
			notes:
				kg != null && kg < lastKg
					? [{ code: "more_reps", from: target, to: reps }]
					: [],
		};
	const eases =
		rir > (last.targetRir ?? DEFAULT_RIR) || (input.loadMultiplier ?? 1) < 1;
	const unrated = straight(last).some((s) => s.rir == null);
	if (
		eases ||
		!unrated ||
		!doneAsPrescribed(last) ||
		(kg != null && kg >= lastKg)
	)
		return { kg, notes: [] };
	return { kg: lastKg, notes: [{ code: "held", kg: lastKg }] };
}

function e1rmBased(
	input: PrescribeInput,
	reps: number,
	rir: number,
	multiplier = 1,
): { kg: number | null; e1rm: number | null } {
	const history = e1rmPoints(input.state, {
		since: trustedSince(input),
	}).map((p) => p.e1rm);
	const last = lastComparable(
		input.state,
		input.plan.repMin,
		input.plan.repMax,
	);
	const s = suggestLoad(
		{
			repMax: reps,
			targetRir: rir,
			loadType: input.loadType,
			historyE1rms: history,
			lastTopKg: last ? topKg(last) : null,
			baselineE1rm: input.baselineE1rm,
			loadMultiplier: multiplier,
		},
		input.settings,
	);
	return {
		kg: s.weightKg,
		e1rm: smoothedE1rm(history) ?? input.baselineE1rm,
	};
}

/**
 * Ghost load from the start estimate (no history, no baseline): the load for `reps` at RPE 6–7
 * or easier, rounded down; the lightest load when nothing related is logged. Null for
 * bodyweight and band work and without an estimate.
 */
function estimated(
	input: PrescribeInput,
	reps: number,
	rir: number,
	multiplier = 1,
): number | null {
	const est = input.estimate;
	const { loadType, settings } = input;
	if (!est || loadType === "bodyweight" || loadType === "band") return null;
	if (est.e1rm == null) {
		const min = minLoad(loadType, settings);
		return min > 0 ? min : null;
	}
	const load = loadFromE1rm(
		est.e1rm,
		reps,
		Math.max(rir, ESTIMATE_MIN_RIR),
		loadType,
		settings,
		multiplier,
	);
	if (est.maxKg == null) return load;
	return Math.min(load, roundLoad(est.maxKg, loadType, settings, "down"));
}

function estimateReason(
	input: PrescribeInput,
	reps: number,
	rir: number,
): Reason {
	const est = input.estimate;
	return {
		code: "estimate",
		fromId: est?.from?.id ?? null,
		from: est?.from?.name ?? null,
		fromE1rm: est?.e1rm != null ? round1(est.fromE1rm) : null,
		factor: est?.e1rm != null ? est.factor : null,
		perDumbbell: input.loadType === "dumbbell",
		reps,
		rir: Math.max(rir, ESTIMATE_MIN_RIR),
	};
}

export function prescribe(input: PrescribeInput): Prescription {
	const { plan, settings, loadType } = input;
	const rir = plan.targetRir ?? DEFAULT_RIR;
	const deload =
		input.phase === "deload"
			? "planned"
			: input.reactiveDeload
				? "reactive"
				: null;

	if (plan.targetLoadKg != null)
		return finish(
			input,
			"lp",
			repeat(plan.sets, plan.targetLoadKg, plan.repMax),
			{
				code: "planned_load",
			},
		);

	if (deload) {
		// Planned deload weeks are already halved in the plan; a reactive one halves here.
		const sets =
			deload === "reactive"
				? Math.max(1, Math.round(plan.sets * DELOAD_SETS))
				: plan.sets;
		if (bodyweightOnly(input))
			return finish(input, "deload", repeat(sets, null, plan.repMax), {
				code: "deload",
				kind: deload,
				bodyweight: true,
			});
		const last = lastComparable(input.state, plan.repMin, plan.repMax);
		const lastTop = last ? topKg(last) : null;
		const deloadRir = Math.max(rir, DELOAD_MIN_RIR);
		const kg =
			loadType === "bodyweight" || loadType === "band"
				? null
				: lastTop != null
					? roundLoad(lastTop * DELOAD_LOAD, loadType, settings, "down")
					: e1rmBased(input, plan.repMax, deloadRir, DELOAD_LOAD).kg;
		const est =
			kg == null ? estimated(input, plan.repMax, deloadRir, DELOAD_LOAD) : null;
		return finish(
			input,
			"deload",
			repeat(sets, kg ?? est, plan.repMax),
			est != null
				? estimateReason(input, plan.repMax, deloadRir)
				: { code: "deload", kind: deload },
		);
	}

	if (input.phase === "ramp_in") {
		// Bodyweight alone: reps at the ramp's effort, nothing to pick a weight for.
		if (bodyweightOnly(input)) return bodyweight(input, rir);
		const base = e1rmBased(input, plan.repMax, rir, input.loadMultiplier ?? 1);
		const est =
			base.kg == null
				? estimated(input, plan.repMax, rir, input.loadMultiplier ?? 1)
				: null;
		if (est != null)
			return finish(
				input,
				"ramp",
				repeat(plan.sets, est, plan.repMax),
				estimateReason(input, plan.repMax, rir),
			);
		const { kg, notes } = guardLoad(input, base.kg, plan.repMax, rir);
		const last = lastComparable(input.state, plan.repMin, plan.repMax);
		return finish(
			input,
			"ramp",
			repeat(plan.sets, kg, plan.repMax),
			withNotes(
				{
					code: "ramp",
					e1rm: base.kg == null ? null : base.e1rm,
					reps: plan.repMax,
					rir,
				},
				assumedNote(input, last),
				...notes,
			),
		);
	}

	if (loadType === "bodyweight" || loadType === "band")
		return bodyweight(input);
	if (plan.role === "main") return mainLift(input, rir);
	return doubleProgression(input, rir);
}

/**
 * Bodyweight work with no weight added on its last comparable exposure (or none logged yet):
 * reps targets only. Weight added there (weighted dips) keeps the kg path: the logger's ghost
 * follows last time's added weight.
 */
function bodyweightOnly(input: PrescribeInput): boolean {
	if (input.loadType !== "bodyweight") return false;
	const last = lastComparable(
		input.state,
		input.plan.repMin,
		input.plan.repMax,
	);
	return !last || !working(last).some((s) => addedKg(s.kg) != null);
}

/** One rep more than the set did, or as many again after a set taken to failure. */
const nextReps = (s: ExposureSet) => {
	const failed =
		s.rir === 0 ||
		(s.rir == null && (s.setType === "failure" || s.setType === "amrap"));
	return (s.reps ?? 0) + (failed ? 0 : 1);
};

/**
 * Reps per set: one more than last time, up to the top of the range (the top the first time).
 * `rampRir`: a ramp-in week, prescribed at that effort.
 */
function bodyweight(input: PrescribeInput, rampRir?: number): Prescription {
	const { plan } = input;
	const last = lastComparable(input.state, plan.repMin, plan.repMax);
	const prev = last ? working(last) : [];
	const reps = Array.from({ length: plan.sets }, (_, i) => {
		const s = prev[Math.min(i, prev.length - 1)];
		return s?.reps == null ? plan.repMax : Math.min(plan.repMax, nextReps(s));
	});
	return finish(
		input,
		rampRir != null ? "ramp" : "double",
		reps.map((r) => ({ kg: null, reps: r })),
		rampRir != null
			? { code: "bodyweight", reps, rir: rampRir }
			: { code: "bodyweight", reps },
	);
}

function mainLift(input: PrescribeInput, rir: number): Prescription {
	const { plan, settings, loadType } = input;
	const state = input.state ?? emptyLiftState();
	const last = lastComparable(state, plan.repMin, plan.repMax);

	if (state.stalls >= LP_MAX_STALLS) {
		// RPE mode: top set at the bottom of the range, back-offs −10 % (§8.2 "RPE").
		const top = e1rmBased(input, plan.repMin, rir);
		if (top.kg == null || top.e1rm == null) return calibrate(input, rir);
		const guard = guardLoad(input, top.kg, plan.repMin, rir);
		const topLoad = guard.kg ?? top.kg;
		const back = roundLoad(
			topLoad * BACKOFF_FACTOR,
			loadType,
			settings,
			"down",
		);
		const switching = last?.mode === "lp";
		return finish(
			input,
			"rpe",
			[
				{ kg: topLoad, reps: plan.repMin },
				...Array.from({ length: Math.max(0, plan.sets - 1) }, () => ({
					kg: back,
					reps: plan.repMin,
				})),
			],
			withNotes(
				switching
					? {
							code: "lp_to_rpe",
							stalls: state.stalls,
							e1rm: round1(top.e1rm),
							reps: plan.repMin,
							rir,
						}
					: { code: "rpe_top", e1rm: round1(top.e1rm), reps: plan.repMin, rir },
				assumedNote(input, last),
				...guard.notes,
			),
		);
	}

	// Linear progression. The first exposure after the ramp (or after a role change) starts
	// from the e1RM; later ones add a fixed step when the last one met its target.
	if (last?.mode !== "lp") {
		const base = e1rmBased(input, plan.repMax, rir);
		if (base.kg == null || base.e1rm == null) return calibrate(input, rir);
		const { kg, notes } = guardLoad(input, base.kg, plan.repMax, rir);
		return finish(
			input,
			"lp",
			repeat(plan.sets, kg, plan.repMax),
			withNotes(
				{
					code: "from_e1rm",
					e1rm: round1(base.e1rm),
					reps: plan.repMax,
					rir,
				},
				assumedNote(input, last),
				...notes,
			),
		);
	}
	const lastTop = topKg(last) ?? 0;
	const work = working(last);
	if (lpMet(last)) {
		const step = input.lowerBody ? LP_INCREMENT.lower : LP_INCREMENT.upper;
		const capped = Math.min(step, lastTop * MAX_JUMP);
		const { kg: shown, note } = atLeastProven(
			input,
			stepUp(lastTop, Math.max(capped, 0), loadType, settings),
			plan.repMax,
			rir,
		);
		const kg = shown ?? lastTop;
		const reps = Math.min(...work.map((s) => s.reps ?? 0));
		return finish(
			input,
			"lp",
			repeat(plan.sets, kg, plan.repMax),
			withNotes(
				{
					code: "lp_add",
					addKg: round1(kg - lastTop),
					sets: work.length,
					reps,
					rir: hardestRir(work),
				},
				assumedNote(input, last),
				note,
			),
		);
	}
	const short = work.reduce(
		(n, s) =>
			n + Math.max(0, (s.targetReps ?? last.repMax ?? 0) - (s.reps ?? 0)),
		0,
	);
	return finish(input, "lp", repeat(plan.sets, lastTop, plan.repMax), {
		code: "lp_repeat",
		short: Math.max(short, 0),
		missingSets: Math.max(0, (last.targetSets ?? 1) - work.length),
		stalls: state.stalls,
	});
}

function calibrate(input: PrescribeInput, rir: number): Prescription {
	const reps = input.plan.repMax;
	const est = estimated(input, reps, rir);
	return finish(
		input,
		"calibrate",
		repeat(input.plan.sets, est, reps),
		est != null
			? estimateReason(input, reps, rir)
			: { code: "calibrate", reps, rir },
	);
}

function doubleProgression(input: PrescribeInput, rir: number): Prescription {
	const { plan, settings, loadType } = input;
	const lo = plan.repMin;
	const hi = plan.repMax;
	const exposures = (input.state?.exposures ?? []).filter(
		(e) => e.mode !== "deload" && working(e).length > 0,
	);
	const last = lastComparable(input.state, lo, hi);
	if (!last) {
		const { kg, e1rm } = e1rmBased(input, hi, rir);
		if (kg == null || e1rm == null) return calibrate(input, rir);
		return finish(input, "double", repeat(plan.sets, kg, hi), {
			code: "from_e1rm",
			e1rm: round1(e1rm),
			reps: hi,
			rir,
		});
	}
	const work = working(last);
	const load = work[0]?.kg ?? topKg(last);
	if (load == null) return calibrate(input, rir);
	const hardest = hardestRir(work);
	// §8.2: every set at the top of the range, effort no harder than one rep past the target.
	if (
		work.length >= Math.min(plan.sets, last.targetSets ?? plan.sets) &&
		work.every((s) => (s.reps ?? 0) >= hi) &&
		(hardest == null || hardest >= rir - 1)
	) {
		const add = Math.max(loadStep(loadType, settings), DP_MIN_PCT * load);
		const { kg: shown, note } = atLeastProven(
			input,
			stepUp(load, add, loadType, settings),
			lo,
			rir,
		);
		const kg = shown ?? load;
		return finish(
			input,
			"double",
			repeat(plan.sets, kg, lo),
			withNotes(
				{
					code: "dp_add_load",
					addKg: round1(kg - load),
					sets: work.length,
					reps: hi,
					rir: hardest,
				},
				assumedNote(input, last),
				note,
			),
		);
	}
	// §8.2 DP_REGRESSION_FLAG: total reps fell by more than one per set → hold at the bottom.
	// Only against the same kind of day, and only the sets both have.
	const prev = exposures
		.filter(
			(e) => e !== last && e.repMin === last.repMin && e.repMax === last.repMax,
		)
		.at(-1);
	if (prev) {
		const both = Math.min(working(prev).length, work.length);
		const total = (e: Exposure) =>
			working(e)
				.slice(0, both)
				.reduce((n, s) => n + (s.reps ?? 0), 0);
		const sameLoad = (working(prev)[0]?.kg ?? null) === load;
		const dropped = total(prev) - total(last);
		if (sameLoad && dropped > both)
			return finish(input, "double", repeat(plan.sets, load, lo), {
				code: "dp_hold",
				dropped,
			});
	}
	const reps = Array.from({ length: plan.sets }, (_, i) =>
		Math.max(lo, Math.min(hi, nextReps(work[Math.min(i, work.length - 1)]))),
	);
	const more = reps.some((r, i) => r > (work[i]?.reps ?? 0));
	const { kg, note } = atLeastProven(input, load, Math.max(...reps), rir);
	return finish(
		input,
		"double",
		reps.map((r) => ({ kg, reps: r })),
		withNotes({ code: "dp_add_reps", reps, same: !more }, note),
	);
}

/** Effort of a logged set as RIR (from RIR or RPE). */
export const setRir = (s: { rir?: number | null; rpe?: number | null }) =>
	rirOf(s);
