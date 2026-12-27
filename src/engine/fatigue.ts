// Reactive deload: recommended only when at least two independent signals agree, because single
// subjective or performance readings are noisy (Saw et al. 2016; Plews et al. 2013 [M]; 02 §2.3).
// Signals (02 §2.1, §8.4 deload_check; thresholds are design choices [W]):
// 1. e1RM flat or falling: slope ≤ +0.25 %/week over ≥ 4 weeks on the main lifts.
// 2. Rep drop-off at the same effort: fewer reps at the same load with RIR no higher than before
//    (performance decline is the defining feature of overreaching, Meeusen et al. 2013 [S]).
// 3. Missed reps: working sets below the prescribed reps at the prescribed load (NSCA 2-for-2
//    logic in reverse, Haff & Triplett 2016 [W]).
// 4. Low readiness in the pre-workout check-ins.
// Format: half the sets at the same frequency, ~95 % load (02 §2.4 volume deload).
import {
	type Exposure,
	e1rmPoints,
	type LiftState,
	working,
} from "./progression.ts";
import { tr } from "./text.ts";
import { isFlat, liftTrend } from "./trend.ts";

const DAY = 86_400_000;

export type SignalCode =
	"e1rm_flat" | "rep_dropoff" | "missed_reps" | "low_readiness";

export type Signal = {
	code: SignalCode;
	hit: boolean;
	/** Exercise ids or counts behind it, for the explanation. */
	detail: { exercises?: string[]; count?: number; of?: number };
};

export type DeloadCheck = {
	signals: Signal[];
	agreeing: number;
	recommend: boolean;
	/** Why there is no recommendation despite signals. */
	blockedBy: "deload_now" | "ramp_in" | "recent_deload" | null;
};

/** Signals that must agree (the task and 02 §2.3: never one signal alone). */
export const MIN_AGREEING = 2;
/** Window for performance signals. */
export const RECENT_DAYS = 14;
/** No back-to-back deloads: at least this many weeks since the last one (design choice). */
export const MIN_WEEKS_BETWEEN = 2;

/**
 * Fewer reps at the same load, effort the same or harder, in the latest two such exposures.
 * Doing what the plan asked for is no drop-off: plans go from 10 reps to 8 at the same load on
 * purpose. Getting there clearly harder than planned (RIR more than one under) still is one.
 */
export function repDropoff(state: LiftState, now: number): boolean {
	const recent = state.exposures.filter(
		(e) => e.mode !== "deload" && e.at > now - RECENT_DAYS * DAY,
	);
	const last = recent.at(-1);
	if (!last) return false;
	const lastWork = working(last);
	const load = lastWork[0]?.kg;
	if (load == null) return false;
	const earlier = state.exposures
		.filter((e) => e !== last && e.mode !== "deload" && e.at < last.at)
		.reverse()
		.find((e) => working(e).some((s) => s.kg === load));
	if (!earlier) return false;
	const at = (e: Exposure) => working(e).filter((s) => s.kg === load);
	const a = at(earlier);
	const b = at(last);
	const n = Math.min(a.length, b.length);
	if (n === 0) return false;
	const asPlanned = b.every(
		(s) =>
			s.targetReps != null &&
			(s.reps ?? 0) >= s.targetReps &&
			(s.rir == null || last.targetRir == null || s.rir >= last.targetRir - 1),
	);
	if (asPlanned) return false;
	const reps = (xs: typeof a) =>
		xs.slice(0, n).reduce((m, s) => m + (s.reps ?? 0), 0) / n;
	const rir = (xs: typeof a) => {
		const r = xs
			.slice(0, n)
			.map((s) => s.rir)
			.filter((x) => x != null);
		return r.length
			? (r as number[]).reduce((m, x) => m + x, 0) / r.length
			: null;
	};
	const rirA = rir(a);
	const rirB = rir(b);
	const sameOrHarder = rirA == null || rirB == null || rirB <= rirA;
	return reps(b) <= reps(a) - 1 && sameOrHarder;
}

/** A working set in the latest exposure fell short of its reps at (or above) its load. */
export function missedReps(state: LiftState, now: number): boolean {
	const last = state.exposures.at(-1);
	if (!last || last.at <= now - RECENT_DAYS * DAY || last.mode === "deload")
		return false;
	return working(last).some(
		(s) =>
			s.targetReps != null &&
			s.reps != null &&
			s.reps < s.targetReps &&
			(s.targetKg == null || (s.kg ?? 0) >= s.targetKg - 1e-9),
	);
}

export function deloadCheck(input: {
	now: number;
	/** Every exercise's state; `mainLifts` picks the ones the e1RM signal uses. */
	states: Record<string, LiftState>;
	mainLifts: readonly string[];
	/** Readiness levels of check-ins in the last 7 days. */
	readiness: readonly ("low" | "normal")[];
	deloadThisWeek: boolean;
	/**
	 * The week is a comeback ramp-in: volume is already about half at RIR 3–4, so a deload
	 * would only halve it again; flat numbers there are expected (design choice).
	 */
	rampIn?: boolean;
	weeksSinceDeload: number | null;
}): DeloadCheck {
	const { now, states } = input;
	const active = Object.entries(states).filter(([, s]) =>
		s.exposures.some((e) => e.at > now - RECENT_DAYS * DAY),
	);

	const trends = input.mainLifts
		.filter((id) => states[id])
		.map((id) => ({ id, t: liftTrend(e1rmPoints(states[id]), now) }))
		.filter((x) => x.t.n >= 4 && x.t.spanWeeks >= 3.5);
	const flat = trends.filter((x) => isFlat(x.t)).map((x) => x.id);
	const dropoff = active
		.filter(([, s]) => repDropoff(s, now))
		.map(([id]) => id);
	const missed = active.filter(([, s]) => missedReps(s, now)).map(([id]) => id);
	const low = input.readiness.filter((r) => r === "low").length;

	const signals: Signal[] = [
		{
			code: "e1rm_flat",
			// Most of the main lifts with enough data, at least one.
			hit:
				trends.length > 0 &&
				flat.length * 2 >= trends.length &&
				flat.length > 0,
			detail: { exercises: flat, count: flat.length, of: trends.length },
		},
		{
			code: "rep_dropoff",
			hit: dropoff.length >= 2,
			detail: { exercises: dropoff, count: dropoff.length },
		},
		{
			code: "missed_reps",
			hit: missed.length >= 2,
			detail: { exercises: missed, count: missed.length },
		},
		{
			code: "low_readiness",
			hit: low >= 2 && low * 2 >= input.readiness.length,
			detail: { count: low, of: input.readiness.length },
		},
	];
	const agreeing = signals.filter((s) => s.hit).length;
	const blockedBy = input.deloadThisWeek
		? "deload_now"
		: input.rampIn
			? "ramp_in"
			: input.weeksSinceDeload != null &&
					input.weeksSinceDeload < MIN_WEEKS_BETWEEN
				? "recent_deload"
				: null;
	return {
		signals,
		agreeing,
		recommend: agreeing >= MIN_AGREEING && blockedBy == null,
		blockedBy: agreeing >= MIN_AGREEING ? blockedBy : null,
	};
}

// Getters so each read follows the current language.
export const SIGNAL_TEXT: Record<SignalCode, string> = {
	get e1rm_flat() {
		return tr({
			en: "Estimated 1RM flat or falling for 4+ weeks",
			sv: "e1RM oförändrad eller sjunkande i 4+ veckor",
		});
	},
	get rep_dropoff() {
		return tr({
			en: "Fewer reps at the same weight and effort",
			sv: "Färre reps med samma vikt och ansträngning",
		});
	},
	get missed_reps() {
		return tr({
			en: "Missed reps at the prescribed weight",
			sv: "Missade reps på den planerade vikten",
		});
	},
	get low_readiness() {
		return tr({
			en: "Low readiness in your check-ins",
			sv: "Låg dagsform i dina incheckningar",
		});
	},
};
