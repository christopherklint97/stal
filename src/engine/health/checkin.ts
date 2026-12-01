// Daily energy, mood and sleep check-in (research 05 §4.3, §6.4). It reuses the readiness
// rules (src/engine/readiness.ts) with energy and mood in place of soreness and stress, and the
// same hard rule: a check-in can only take away or swap, never add. Energy is not a target.
import { type Checkin, readinessLevel } from "../readiness.ts";

export type Ill = "none" | "above_neck" | "below_neck_or_fever";

export type DailyCheckin = {
	date: string; // YYYY-MM-DD, her local day
	energy: number;
	mood: number;
	sleep: number;
	ill: Ill;
};

export const asReadiness = (c: DailyCheckin): Checkin => ({
	sleep: c.sleep,
	soreness: 6 - c.energy,
	stress: 6 - c.mood,
});

/** "run": a walk–run session from the run plan (the walk-to-run 5K path, research 05 §3.3). */
export type SessionKind = "strength" | "aerobic" | "mobility" | "run";

/** What a low day offers instead of the plan; the first is the gentle default (§6.4). */
export type DayOption =
	| "as_planned"
	| "short_easy"
	| "easy_walk"
	| "easy_pace"
	| "half_minutes"
	| "walk_only"
	| "easy_run"
	| "rest";

export type DayAdjustment = {
	level: "normal" | "low" | "ill_light" | "ill_rest";
	reason:
		| null
		| "ILL_REST"
		| "ILL_LIGHT"
		| "LOW_READINESS_ABSOLUTE"
		| "LOW_READINESS_BASELINE";
	options: DayOption[];
	/** Lower the effort to "easy" and hold rung advances today. */
	easy: boolean;
};

/** `adjust_today`: an ill or low day offers gentler options; a normal day changes nothing. */
export function adjustToday(
	kind: SessionKind,
	c: DailyCheckin,
	earlier: readonly DailyCheckin[],
): DayAdjustment {
	if (c.ill === "below_neck_or_fever")
		return {
			level: "ill_rest",
			reason: "ILL_REST",
			options: ["rest"],
			easy: true,
		};
	// A run (the run plan already made it easy and shorter, see src/server/run/plan.ts): that
	// easy, short run, a walk of the same minutes, or rest. The same on a low day and with a
	// head cold, and the same on Today and /run (§6.4).
	const runOptions: DayOption[] = ["easy_run", "walk_only", "rest"];
	if (c.ill === "above_neck" && kind === "run")
		return {
			level: "ill_light",
			reason: "ILL_LIGHT",
			options: runOptions,
			easy: true,
		};
	if (c.ill === "above_neck")
		return {
			level: "ill_light",
			reason: "ILL_LIGHT",
			options: ["rest", "easy_walk"],
			easy: true,
		};
	const lvl = readinessLevel(asReadiness(c), earlier.map(asReadiness));
	if (lvl.level === "low") {
		const options: DayOption[] =
			kind === "strength"
				? ["short_easy", "easy_walk", "rest"]
				: kind === "aerobic"
					? ["easy_pace", "half_minutes", "rest"]
					: kind === "run"
						? runOptions
						: ["as_planned", "rest"];
		return {
			level: "low",
			reason:
				lvl.reason === "baseline"
					? "LOW_READINESS_BASELINE"
					: "LOW_READINESS_ABSOLUTE",
			options,
			easy: true,
		};
	}
	return {
		level: "normal",
		reason: null,
		options: ["as_planned"],
		easy: false,
	};
}

export type WellnessFlag =
	| "PERSISTENT_LOW_ENERGY"
	| "PERSISTENT_LOW_MOOD"
	| "ENERGY_TREND_LOW";

const mean = (xs: number[]) =>
	xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

function dayNumber(date: string): number {
	return Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

/**
 * `weekly_wellness`: ten or more low days in the last 14 is worth a doctor's visit (fixed,
 * non-diagnostic text); a 7-day energy mean half a point under the 28-day mean holds progression.
 */
export function wellness(
	checkins: readonly DailyCheckin[],
	today: string,
): { flags: WellnessFlag[]; e7: number | null; e28: number | null } {
	const t = dayNumber(today);
	const within = (n: number) =>
		checkins.filter((c) => {
			const d = t - dayNumber(c.date);
			return d >= 0 && d < n;
		});
	const last14 = within(14);
	const e7 = mean(within(7).map((c) => c.energy));
	const e28 = mean(within(28).map((c) => c.energy));
	const flags: WellnessFlag[] = [];
	if (
		last14.filter((c) => c.energy <= 2).length >= 10 ||
		last14.filter((c) => c.sleep <= 2).length >= 10
	)
		flags.push("PERSISTENT_LOW_ENERGY");
	if (last14.filter((c) => c.mood <= 2).length >= 10)
		flags.push("PERSISTENT_LOW_MOOD");
	if (e7 != null && e28 != null && within(28).length >= 10 && e7 < e28 - 0.5)
		flags.push("ENERGY_TREND_LOW");
	return { flags, e7, e28 };
}

export type EnergyPattern = {
	afterActive: number;
	other: number;
	nAfter: number;
	nOther: number;
};

/**
 * Descriptive pattern (§4.3): energy on days after she moved vs other days. Only after four
 * weeks and 20 check-ins, and only as her own numbers; never a causal claim.
 */
export function energyPattern(
	checkins: readonly DailyCheckin[],
	activeDays: ReadonlySet<string>,
): EnergyPattern | null {
	if (checkins.length < 20) return null;
	const days = checkins.map((c) => dayNumber(c.date));
	if (Math.max(...days) - Math.min(...days) < 27) return null;
	const prev = (date: string) =>
		new Date((dayNumber(date) - 1) * 86_400_000).toISOString().slice(0, 10);
	const after = checkins.filter((c) => activeDays.has(prev(c.date)));
	const other = checkins.filter((c) => !activeDays.has(prev(c.date)));
	if (after.length < 5 || other.length < 5) return null;
	const r = (x: number | null) => Math.round((x ?? 0) * 10) / 10;
	return {
		afterActive: r(mean(after.map((c) => c.energy))),
		other: r(mean(other.map((c) => c.energy))),
		nAfter: after.length,
		nOther: other.length,
	};
}
