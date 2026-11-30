// The pain gate: a 0–10 check-in after every run and again the next morning decides whether the
// plan progresses (green), holds and shortens the next run (amber) or stops running for a few
// days and steps back (red).
//
// Evidence (02 §4.5): pain-monitoring models (Thomeé 1997 for patellofemoral pain; Silbernagel
// et al. 2007 RCT in Achilles tendinopathy) let activity continue when pain stays in a safe zone
// (0–2 safe, 2–5 acceptable, > 5 high risk), settles by the next morning and doesn't rise week to
// week [M]. The app is stricter because nobody clinical is watching and the knee history is
// recurrent (design choice within the model's "acceptable" zone [W]):
// - GREEN: during/after the run ≤ 3/10 and the next morning back to the usual baseline (≤ +1).
// - AMBER: after the run > 3, next morning +2 over baseline, or scores rising over the week.
// - RED: limp, swelling, > 5 during/after, next morning +3 or more over baseline.
// 02 §8.5 pain_gate; escalation (three ambers in 14 days count as red) and the referral (two reds
// in 28 days → see a physio) follow gate_next_run and §7.2.
//
// The gate never diagnoses. Its texts describe the pattern and the action (02 §7.3).
import type { Region } from "../red-flags.ts";
import { tr } from "../text.ts";

export type Gate = "green" | "amber" | "red";

export const PAIN_AREAS = [
	"knee",
	"hip",
	"shin",
	"calf_achilles",
	"foot_ankle",
	"other",
] as const;
export type PainArea = (typeof PAIN_AREAS)[number];

export const GREEN_MAX = 3;
export const RED_OVER = 5;
export const MORNING_AMBER = 2;
export const MORNING_RED = 3;
export const AMBER_ESCALATE = { count: 3, days: 14 } as const;
export const PHYSIO_REDS = { count: 2, days: 28 } as const;
/** Days without running after a red gate (02 §8.5 block_running(days=3)). */
export const RED_REST_DAYS = 3;
/** Amber: the next run is cut to this share (02 §8.5 planned.duration *= 0.7). */
export const AMBER_CUT = 0.7;

export type AfterRunCheck = {
	score: number;
	area: PainArea | null;
	limp: boolean;
	swelling: boolean;
};

export type MorningCheck = {
	score: number;
	area: PainArea | null;
	limp?: boolean;
	swelling?: boolean;
};

export type GateCode =
	| "limp"
	| "swelling"
	| "after_high"
	| "after_moderate"
	| "morning_high"
	| "morning_up"
	| "rising"
	| "ambers_14d"
	| "settled";

export type GateResult = {
	gate: Gate;
	/** No next-morning check-in yet: the result may still get worse. */
	provisional: boolean;
	codes: GateCode[];
	area: PainArea | null;
};

/**
 * Scores rising over the week: at least three after-run scores in 7 days, each higher than the
 * one before, the last at least 2 (design choice for 02 §4.5 "no upward trend over 7 days").
 */
export function rising(
	scores: readonly { day: number; score: number }[],
	day: number,
) {
	const week = scores.filter((s) => s.day > day - 7 && s.day <= day);
	if (week.length < 3) return false;
	const last3 = week.slice(-3);
	return (
		last3[0].score < last3[1].score &&
		last3[1].score < last3[2].score &&
		last3[2].score >= 2
	);
}

export function gateOf(input: {
	after: AfterRunCheck | null;
	morning: MorningCheck | null;
	/** The owner's usual morning knee feeling, 0–10 (02 §8.5 knee_baseline). */
	baseline: number;
	/** Earlier after-run scores, for the trend (this run's score is added). */
	trend?: readonly { day: number; score: number }[];
	day?: number;
}): GateResult | null {
	const { after, morning } = input;
	if (!after && !morning) return null;
	const red: GateCode[] = [];
	const amber: GateCode[] = [];
	if (after?.limp || morning?.limp) red.push("limp");
	if (after?.swelling || morning?.swelling) red.push("swelling");
	if (after && after.score > RED_OVER) red.push("after_high");
	else if (after && after.score > GREEN_MAX) amber.push("after_moderate");
	if (morning) {
		const over = morning.score - input.baseline;
		if (over >= MORNING_RED) red.push("morning_high");
		else if (over >= MORNING_AMBER) amber.push("morning_up");
	}
	if (after && input.day != null && input.trend) {
		const scores = [...input.trend, { day: input.day, score: after.score }];
		if (rising(scores, input.day)) amber.push("rising");
	}
	const area = morning?.area ?? after?.area ?? null;
	const provisional = morning == null;
	if (red.length) return { gate: "red", provisional, codes: red, area };
	if (amber.length) return { gate: "amber", provisional, codes: amber, area };
	return { gate: "green", provisional, codes: ["settled"], area };
}

/** Three ambers within 14 days count as a red (02 §8.5 amber_count(last_14d) >= 3). */
export function escalate(
	gate: Gate,
	day: number,
	earlierAmbers: readonly number[],
): Gate {
	if (gate !== "amber") return gate;
	const n =
		earlierAmbers.filter((d) => d > day - AMBER_ESCALATE.days && d <= day)
			.length + 1;
	return n >= AMBER_ESCALATE.count ? "red" : gate;
}

/** Two reds within 28 days: suggest a physiotherapist (02 §7.2, §8.5 refer("physio")). */
export function needsPhysio(
	redDays: readonly number[],
	today: number,
): boolean {
	return (
		redDays.filter((d) => d > today - PHYSIO_REDS.days && d <= today).length >=
		PHYSIO_REDS.count
	);
}

/** The body region a run pain feeds into the lifting pain flags (red-flags.ts). */
export function regionOfArea(area: PainArea | null): Region | null {
	switch (area) {
		case "knee":
			return "knee";
		case "hip":
			return "hip";
		case "shin":
		case "calf_achilles":
		case "foot_ankle":
			return "ankle";
		default:
			return null;
	}
}

/**
 * Fixed, non-diagnostic referral text (02 §7.3: describe the pattern and the action, never
 * name a condition, never "run through it").
 */
export const PHYSIO_MESSAGE =
	"Two runs in four weeks ended in pain that stopped the plan. That pattern is worth having a physiotherapist look at; it can have many causes and I can't assess it. Until then the plan keeps runs short and easy, and won't add volume.";

/** PHYSIO_MESSAGE in the current language. */
export const physioMessage = () =>
	tr({
		en: PHYSIO_MESSAGE,
		sv: "Två löppass på fyra veckor slutade med smärta som stoppade planen. Det mönstret är värt att låta en fysioterapeut titta på; det kan ha många orsaker och jag kan inte bedöma det. Till dess håller planen löppassen korta och lugna och ökar inte volymen.",
	});
