// One week of lifting and running on a single calendar (concurrent training, 02 §3).
//
// Rules (02 §3.2, §8.6):
// - Lift before running on the same day: running first blunts the lifting session more than
//   the reverse (Wilson et al. 2012; Eddens et al. 2018) [M] (rule 2).
// - No long or hard run in the 24 h before a heavy leg day, and none on it (rule 3: leg
//   strength suffers most from running volume in the same window; Sabag et al. 2018) [M].
// - Two hard runs never on consecutive days; until quality work starts, runs are on
//   non-consecutive days (02 §8.5 "3 sessions/week on non-consecutive days").
// - At least one day a week with neither (02 §8.6 rest_day).
// - One run per day at most; a run that doesn't fit the rest of the week is dropped, never
//   doubled up (completion-based, like the lifting plan).
// Soft (warn only): a heavy leg day within 48 h after a long run; a long run on a lifting day.
import { tr } from "../text.ts";
import { weekday } from "./days.ts";
import type { RunType } from "./plan.ts";

export type LiftDay = {
	day: number;
	/** Routine id (planned) or session id (done). */
	id: string;
	name: string;
	/** Main-role squat or deadlift in the session (02 §3.2 rule 3 "heavy lower"). */
	heavyLower: boolean;
	done: boolean;
};

export type CalRun = {
	key: string;
	type: RunType;
	minutes: number;
	/** Fixed day: done, or moved by the user/a draft. null = the scheduler places it. */
	day: number | null;
	done: boolean;
	blocked?: boolean;
};

export type CollisionCode =
	| "hard_before_heavy"
	| "hard_on_heavy"
	| "hard_back_to_back"
	| "consecutive_runs"
	| "two_runs_one_day"
	| "no_rest_day"
	| "heavy_after_long"
	| "long_on_lift_day";

export type Collision = {
	code: CollisionCode;
	severity: "hard" | "soft";
	day: number;
	runKey: string | null;
	text: string;
};

const HARD: ReadonlySet<RunType> = new Set(["long", "quality"]);
export const isHardRun = (t: RunType) => HARD.has(t);

/** Default lifting weekdays (Mon = 0) for 3–6 days a week (design choice; user-editable). */
export const DEFAULT_LIFT_WEEKDAYS: Record<number, number[]> = {
	1: [0],
	2: [0, 3],
	3: [0, 2, 4],
	4: [0, 1, 3, 4],
	5: [0, 1, 2, 4, 5],
	6: [0, 1, 2, 3, 4, 5],
	7: [0, 1, 2, 3, 4, 5, 6],
};

/** Is a session a heavy leg day? Main-role squat or deadlift (comeback.ts S.squat/S.deadlift). */
export function isHeavyLower(
	items: readonly { exerciseId: string; role?: string | null }[],
): boolean {
	return items.some(
		(i) =>
			(i.exerciseId === "Barbell_Squat" ||
				i.exerciseId === "Barbell_Deadlift") &&
			(i.role == null || i.role === "main"),
	);
}

const NAMES = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
];
const NAMES_SV = [
	"måndag",
	"tisdag",
	"onsdag",
	"torsdag",
	"fredag",
	"lördag",
	"söndag",
];
const dayName = (d: number) =>
	tr({ en: NAMES[weekday(d)], sv: NAMES_SV[weekday(d)] });

/** Every rule broken by a placement (runs with a day only). */
export function collisions(input: {
	week: number;
	lifts: readonly LiftDay[];
	runs: readonly CalRun[];
	/** Consecutive easy run days are fine once quality work has started. */
	consecutiveOk: boolean;
}): Collision[] {
	const out: Collision[] = [];
	const placed = input.runs.filter(
		(r): r is CalRun & { day: number } => r.day != null && !r.blocked,
	);
	const liftsOn = (d: number) => input.lifts.filter((l) => l.day === d);
	const heavyOn = (d: number) => liftsOn(d).some((l) => l.heavyLower);
	const runsOn = (d: number) => placed.filter((r) => r.day === d);
	for (const r of placed) {
		const hard = isHardRun(r.type);
		const long = r.type === "long";
		const label = long ? "Long run" : "Hard run";
		const labelSv = long ? "Långpass" : "Hårt pass";
		if (hard && heavyOn(r.day + 1))
			out.push({
				code: "hard_before_heavy",
				severity: "hard",
				day: r.day,
				runKey: r.key,
				text: tr({
					en: `${label} on ${dayName(r.day)} is the day before a heavy leg session. Keep the 24 h before squats or deadlifts free of long or hard runs.`,
					sv: `${labelSv} på ${dayName(r.day)} ligger dagen före ett tungt benpass. Håll dygnet före knäböj eller marklyft fritt från långa eller hårda löppass.`,
				}),
			});
		if (hard && heavyOn(r.day))
			out.push({
				code: "hard_on_heavy",
				severity: "hard",
				day: r.day,
				runKey: r.key,
				text: tr({
					en: `${label} on the same day as a heavy leg session (${dayName(r.day)}). Move one of them.`,
					sv: `${labelSv} samma dag som ett tungt benpass (${dayName(r.day)}). Flytta ett av dem.`,
				}),
			});
		if (r.type === "long" && !heavyOn(r.day + 1) && heavyOn(r.day + 2))
			out.push({
				code: "heavy_after_long",
				severity: "soft",
				day: r.day,
				runKey: r.key,
				text: tr({
					en: `Heavy leg session within 48 h after the long run. Legs may feel flat on ${dayName(r.day + 2)}.`,
					sv: `Tungt benpass inom 48 h efter långpasset. Benen kan kännas tunga på ${dayName(r.day + 2)}.`,
				}),
			});
		if (r.type === "long" && liftsOn(r.day).length && !heavyOn(r.day))
			out.push({
				code: "long_on_lift_day",
				severity: "soft",
				day: r.day,
				runKey: r.key,
				text: tr({
					en: `Long run on a lifting day (${dayName(r.day)}): lift first and keep the session short.`,
					sv: `Långpass på en styrkedag (${dayName(r.day)}): lyft först och håll styrkepasset kort.`,
				}),
			});
		const next = runsOn(r.day + 1);
		for (const n of next) {
			if (hard && isHardRun(n.type))
				out.push({
					code: "hard_back_to_back",
					severity: "hard",
					day: n.day,
					runKey: n.key,
					text: tr({
						en: `Two hard runs on back-to-back days (${dayName(r.day)} and ${dayName(n.day)}).`,
						sv: `Två hårda löppass två dagar i rad (${dayName(r.day)} och ${dayName(n.day)}).`,
					}),
				});
			else if (!input.consecutiveOk && !(r.done && n.done))
				out.push({
					code: "consecutive_runs",
					severity: "hard",
					day: n.day,
					runKey: n.key,
					text: tr({
						en: `Runs on back-to-back days (${dayName(r.day)} and ${dayName(n.day)}). For now, leave a day between runs.`,
						sv: `Löpning två dagar i rad (${dayName(r.day)} och ${dayName(n.day)}). Ha en dag mellan löppassen tills vidare.`,
					}),
				});
		}
	}
	for (let d = input.week; d < input.week + 7; d++) {
		const rs = runsOn(d);
		if (rs.length > 1 && !rs.every((r) => r.done))
			out.push({
				code: "two_runs_one_day",
				severity: "hard",
				day: d,
				runKey: rs.find((r) => !r.done)?.key ?? null,
				text: tr({
					en: `Two runs on ${dayName(d)}. A missed run is skipped, never doubled up.`,
					sv: `Två löppass på ${dayName(d)}. Ett missat pass hoppas över, det dubblas aldrig.`,
				}),
			});
	}
	let rest = false;
	for (let d = input.week; d < input.week + 7; d++)
		if (!runsOn(d).length && !liftsOn(d).length) rest = true;
	if (!rest)
		out.push({
			code: "no_rest_day",
			severity: "hard",
			day: input.week + 6,
			runKey: null,
			text: tr({
				en: "No day off this week. Keep at least one day without lifting or running.",
				sv: "Ingen vilodag den här veckan. Ha minst en dag utan både styrka och löpning.",
			}),
		});
	return out;
}

export type ScheduleInput = {
	week: number;
	today: number;
	lifts: readonly LiftDay[];
	/** In priority order of the plan (easy, quality, easy, long). */
	runs: readonly CalRun[];
	/** Preferred run weekdays (Mon = 0), soft. */
	preferred?: readonly number[];
	consecutiveOk: boolean;
	/** First day open runs may go on (the day after a red-check rest). */
	from?: number;
};

export type CalendarItem =
	| { kind: "lift"; lift: LiftDay }
	| { kind: "run"; run: CalRun & { day: number } };

export type ScheduledWeek = {
	days: { day: number; items: CalendarItem[] }[];
	runs: CalRun[];
	/** Planned runs that don't fit the rest of the week (missed runs shift; no doubling). */
	dropped: string[];
	collisions: Collision[];
};

function* combos(
	pool: readonly number[],
	k: number,
	from = 0,
): Generator<number[]> {
	if (k === 0) {
		yield [];
		return;
	}
	for (let i = from; i <= pool.length - k; i++)
		for (const rest of combos(pool, k - 1, i + 1)) yield [pool[i], ...rest];
}

/** Drop order when runs don't fit: easy runs first, then quality; the long run last. */
const DROP_RANK: Record<RunType, number> = {
	easy: 0,
	strides: 1,
	walk_run: 2,
	quality: 3,
	long: 4,
};

/**
 * Place the week's open runs on the remaining days so no hard rule breaks. Runs with a day keep
 * it (done ones, and the user's moves, which only warn). Days before today are gone.
 */
export function scheduleWeek(input: ScheduleInput): ScheduledWeek {
	const { week, lifts } = input;
	const fixed = input.runs.filter((r) => r.day != null);
	let open = input.runs.filter((r) => r.day == null && !r.blocked);
	const blocked = input.runs.filter((r) => r.day == null && r.blocked);
	const first = Math.max(week, input.today, input.from ?? week);
	const taken = new Set(fixed.map((r) => r.day));
	const pool: number[] = [];
	for (let d = first; d < week + 7; d++) if (!taken.has(d)) pool.push(d);
	const preferred = new Set(input.preferred ?? []);
	const liftOn = (d: number) => lifts.some((l) => l.day === d);
	// Hard collisions already there from the lifts and fixed runs (the user's moves) aren't the
	// scheduler's to fix; any new one rules a placement out.
	const sig = (c: Collision) => `${c.code}:${c.day}:${c.runKey}`;
	const baseline = new Set(
		collisions({ week, lifts, runs: fixed, consecutiveOk: input.consecutiveOk })
			.filter((c) => c.severity === "hard")
			.map(sig),
	);

	const score = (assign: number[], runs: readonly CalRun[]): number | null => {
		const all = [...fixed, ...runs.map((r, i) => ({ ...r, day: assign[i] }))];
		const cs = collisions({
			week,
			lifts,
			runs: all,
			consecutiveOk: input.consecutiveOk,
		});
		if (cs.some((c) => c.severity === "hard" && !baseline.has(sig(c))))
			return null;
		let cost = cs.filter((c) => c.severity === "soft").length * 10;
		runs.forEach((r, i) => {
			const d = assign[i];
			if (liftOn(d)) cost += 3;
			if (r.type === "long" && weekday(d) < 5) cost += 2;
			if (preferred.size && !preferred.has(weekday(d))) cost += 1;
		});
		// Keep the order of the plan (easy, quality, easy, long) through the week.
		for (let i = 1; i < assign.length; i++)
			if (assign[i] < assign[i - 1]) cost += 1;
		return cost;
	};

	const dropped: string[] = [];
	let best: number[] = [];
	for (;;) {
		let bestCost = Number.POSITIVE_INFINITY;
		best = [];
		// Any permutation matters (run types differ), so try each combination in each order.
		for (const days of combos(pool, open.length))
			for (const perm of permutations(days)) {
				const c = score(perm, open);
				if (c != null && c < bestCost) {
					bestCost = c;
					best = perm;
				}
			}
		if (bestCost < Number.POSITIVE_INFINITY || open.length === 0) break;
		const drop = open.reduce(
			(lo, r, i) => (DROP_RANK[r.type] < DROP_RANK[open[lo].type] ? i : lo),
			0,
		);
		dropped.push(open[drop].key);
		open = open.filter((_, i) => i !== drop);
	}
	const runs: CalRun[] = [
		...fixed,
		...open.map((r, i) => ({ ...r, day: best[i] })),
		...blocked,
	];
	const placed = runs.filter(
		(r): r is CalRun & { day: number } => r.day != null,
	);
	const days = Array.from({ length: 7 }, (_, i) => {
		const day = week + i;
		// Same day: lift first, then run (02 §3.2 rule 2).
		const items: CalendarItem[] = [
			...lifts
				.filter((l) => l.day === day)
				.map((lift) => ({ kind: "lift" as const, lift })),
			...placed
				.filter((r) => r.day === day)
				.map((run) => ({ kind: "run" as const, run })),
		];
		return { day, items };
	});
	return {
		days,
		runs,
		dropped,
		collisions: collisions({
			week,
			lifts,
			runs,
			consecutiveOk: input.consecutiveOk,
		}),
	};
}

function* permutations(xs: readonly number[]): Generator<number[]> {
	if (xs.length <= 1) {
		yield [...xs];
		return;
	}
	for (let i = 0; i < xs.length; i++)
		for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)]))
			yield [xs[i], ...rest];
}
