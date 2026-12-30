// The single-run cap: the hard limit on how long one run may be, applied to every planned run,
// every coach draft and every check of a logged run. Nothing in the app may exceed it.
//
// Evidence (02 §4.3): in the Garmin-RUNSAFE cohort (Frandsen et al. 2025; 5,205 runners,
// 588,071 sessions), a run longer than 110 % of the longest run in the previous 30 days was
// associated with more overuse injuries (HRR 1.64 for a 10–30 % spike); the authors suggest a
// session cut-off below 10 % [M, observational]. Week-to-week ratios and ACWR were not
// associated (and ACWR is not used as a gate, 02 §4.3).
//
// Rules (02 §8.5 gate_next_run, SPIKE_CAP):
// - A planned run is at most 108 % of the longest run in the last 30 days, measured in BOTH time
//   and distance (design choice inside the authors' "below 10 %"). 110 % is the absolute limit
//   that no path may cross (HARD_CAP), not even with rounding.
// - The reference is the longest run in the 30 days before the day of the run; a step-back
//   week does not reset it (02 §5 long-run arithmetic).
// - No run in the last 30 days (the very first run, or a long break): there is no reference,
//   so the run gets the first-run allowance instead: the shape of the first walk-run session
//   (5 min walk, 6 × (1 min run + 2 min walk), 5 min walk = 28 min, under 3 km). Design choice:
//   02 §4.6 starts every return with the walk-run ladder.
// - An activity under SHORTEST_RUN_MIN is no run (a watch started by mistake), and no run is
//   planned shorter than that. A distance of 0 (treadmill) or slower than any walk is unknown.

export const SPIKE_CAP = 1.08;
export const HARD_CAP = 1.1;
export const CAP_WINDOW_DAYS = 30;
/** No reference in the window: the first walk-run session fits inside this (design choice). */
export const FIRST_RUN_ALLOWANCE = { minutes: 30, km: 3 } as const;

/** Shorter than this isn't a run: not planned, and no reference for the next (design choice). */
export const SHORTEST_RUN_MIN = 10;
/** Minutes per km slower than any walk: the distance wasn't measured. */
const NO_DISTANCE_PACE = 30;

export type CapRun = {
	/** Local day number of the run. */
	day: number;
	minutes: number;
	km: number | null;
};

export type Cap = {
	/** Longest run in the window by time and by distance; null = no run in the window. */
	reference: { minutes: number; km: number | null } | null;
	/** The most a run on `day` may be. */
	maxMinutes: number;
	maxKm: number;
	/** true when the first-run allowance applies (no run in the last 30 days). */
	allowance: boolean;
	factor: number;
};

/** Runs in the 30 days before `day` (not the day itself, so a second run that day can't lift it). */
export function windowRuns<T extends CapRun>(
	runs: readonly T[],
	day: number,
): T[] {
	return runs.filter((r) => r.day < day && r.day >= day - CAP_WINDOW_DAYS);
}

export function capFor(
	runs: readonly CapRun[],
	day: number,
	factor: number = SPIKE_CAP,
): Cap {
	if (factor > HARD_CAP) throw new Error("cap factor over the hard limit");
	const inWindow = windowRuns(runs, day).filter(
		(r) => r.minutes >= SHORTEST_RUN_MIN,
	);
	if (inWindow.length === 0)
		return {
			reference: null,
			maxMinutes: FIRST_RUN_ALLOWANCE.minutes,
			maxKm: FIRST_RUN_ALLOWANCE.km,
			allowance: true,
			factor,
		};
	const minutes = Math.max(...inWindow.map((r) => r.minutes));
	const kms = inWindow.flatMap((r) =>
		r.km != null && r.km * NO_DISTANCE_PACE >= r.minutes ? [r.km] : [],
	);
	const km = kms.length ? Math.max(...kms) : null;
	return {
		reference: { minutes, km },
		// Floor to a tenth so rounding never lifts a run over the factor.
		maxMinutes: Math.floor(minutes * factor * 10) / 10,
		maxKm:
			km == null
				? Number.POSITIVE_INFINITY
				: Math.floor(km * factor * 100) / 100,
		allowance: false,
		factor,
	};
}

/** The most a run may be in minutes: the time cap, and the distance cap at the recent pace. */
export function capMinutes(cap: Cap, pace: number | null): number {
	return pace != null && Number.isFinite(cap.maxKm)
		? Math.max(SHORTEST_RUN_MIN, Math.min(cap.maxMinutes, cap.maxKm * pace))
		: cap.maxMinutes;
}

/** How far a logged run went over its 30-day reference (0.12 = 12 % over); null = within. */
export function spikeOf(
	run: CapRun,
	earlier: readonly CapRun[],
): { pct: number; by: "time" | "distance" } | null {
	const cap = capFor(earlier, run.day, 1);
	if (cap.allowance) return null;
	const ref = cap.reference;
	if (!ref) return null;
	const overT = run.minutes / ref.minutes - 1;
	const overD = run.km != null && ref.km ? run.km / ref.km - 1 : -1;
	const worst = Math.max(overT, overD);
	if (worst <= SPIKE_CAP - 1 + 1e-9) return null;
	return { pct: worst, by: overD > overT ? "distance" : "time" };
}
