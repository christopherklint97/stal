// Unrated sets (no RPE/RIR logged) and the no-surprise rule: a session done exactly as
// prescribed never lowers the next load for the same rep target.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Locale, setLocaleResolver } from "#/i18n/locale.ts";
import { comebackSpecs, SPINAL_MIN_RIR, TEMPLATES } from "./comeback.ts";
import { e1rm, effectiveRir, prescriptionE1rm } from "./e1rm.ts";
import {
	advanceLiftState,
	type Exposure,
	e1rmPoints,
	emptyLiftState,
	type LiftState,
	type PrescribeInput,
	type Prescription,
	prescribe,
} from "./progression.ts";
import { DEFAULT_SETTINGS, type LoadType } from "./settings.ts";

// English unless a test says otherwise; afterwards the resolver that was plugged in (the
// server's, once a server test loaded it) is put back.
let resolver: () => Locale = () => "en";
beforeEach(() => {
	resolver = setLocaleResolver(() => "en");
});
afterEach(() => setLocaleResolver(resolver));

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 30);

type Done = {
	kg: number | null;
	reps: number;
	rir?: number | null;
	targetReps?: number | null;
	/** The ghost load; defaults to the load done (as prescribed). */
	targetKg?: number | null;
	setType?: string;
};

/** One session's sets on one lift, with what was planned. */
const exposure = (
	i: number,
	sets: Done[],
	plan: {
		repMin: number;
		repMax: number;
		targetRir: number | null;
		targetSets?: number;
		mode?: Exposure["mode"];
	},
): Exposure => ({
	sessionId: `s${i}`,
	at: T0 + i * 3 * DAY,
	mode: plan.mode ?? "ramp",
	targetSets: plan.targetSets ?? sets.length,
	repMin: plan.repMin,
	repMax: plan.repMax,
	targetRir: plan.targetRir,
	sets: sets.map((s) => ({
		setType: s.setType ?? "working",
		kg: s.kg,
		reps: s.reps,
		rir: s.rir ?? null,
		targetReps: s.targetReps === undefined ? plan.repMax : s.targetReps,
		targetKg: s.targetKg === undefined ? s.kg : s.targetKg,
	})),
});

const fold = (xs: Exposure[]): LiftState =>
	xs.reduce(advanceLiftState, emptyLiftState());

const input = (
	state: LiftState | undefined,
	plan: Partial<PrescribeInput["plan"]> = {},
	over: Partial<PrescribeInput> = {},
): PrescribeInput => ({
	plan: {
		sets: 2,
		repMin: 10,
		repMax: 12,
		targetRir: 4,
		targetLoadKg: null,
		role: "accessory",
		...plan,
	},
	loadType: "dumbbell",
	lowerBody: false,
	phase: "ramp_in",
	loadMultiplier: 1,
	state,
	baselineE1rm: null,
	settings: DEFAULT_SETTINGS,
	// Three days after the last session.
	now: (state?.exposures.at(-1)?.at ?? 0) + 3 * 86_400_000,
	...over,
});

/** The prescription reading, with every exposure recent enough to trust. */
const ANY = { since: Number.NEGATIVE_INFINITY };

const top = (p: Prescription) =>
	p.sets.reduce<number | null>(
		(m, s) => (s.kg == null ? m : Math.max(m ?? 0, s.kg)),
		null,
	);

describe("effective RIR for unrated sets", () => {
	const target = { rir: 4, reps: 8 };
	test("a logged rating wins", () => {
		expect(effectiveRir({ reps: 8, rir: 1 }, target)).toEqual({
			rir: 1,
			source: "logged",
		});
	});
	test("target reps hit: the planned RIR, at most 4", () => {
		expect(effectiveRir({ reps: 8, rir: null }, target)).toEqual({
			rir: 4,
			source: "assumed_met",
		});
		expect(effectiveRir({ reps: 8, rir: null }, { rir: 6, reps: 8 }).rir).toBe(
			4,
		);
	});
	test("never pushes reps + RIR past Epley's range", () => {
		expect(
			effectiveRir({ reps: 10, rir: null }, { rir: 4, reps: 10 }).rir,
		).toBe(2);
		expect(
			effectiveRir({ reps: 15, rir: null }, { rir: 4, reps: 15 }).rir,
		).toBe(0);
	});
	test("reps short of the target: RIR 0", () => {
		expect(effectiveRir({ reps: 6, rir: null }, target)).toEqual({
			rir: 0,
			source: "assumed_missed",
		});
	});
	test("no target: plain Epley as before", () => {
		expect(
			effectiveRir({ reps: 8, rir: null }, { rir: null, reps: 8 }),
		).toEqual({ rir: null, source: "none" });
	});
});

describe("the owner's Upper 1 (ramp-in week 1, nothing rated)", () => {
	// Hammer curls 2 × 16 kg × 12 at target RIR 4, both sets at the target reps.
	const curls = fold([
		exposure(
			1,
			[
				{ kg: 16, reps: 12 },
				{ kg: 16, reps: 12 },
			],
			{ repMin: 10, repMax: 12, targetRir: 4 },
		),
	]);

	test("hammer curls hold 16 kg × 12 in ramp week 2, and say why", () => {
		const p = prescribe(input(curls));
		expect(p.sets).toEqual([
			{ kg: 16, reps: 12 },
			{ kg: 16, reps: 12 },
		]);
		expect(p.text).toBe(
			"Ramp-in: 12 reps at RIR 4 · No effort rating: counted as 0 reps in reserve (an estimate counts at most 12 reps) · kept at 16 kg: every set done as planned last time",
		);
	});

	test("ramp week 3 (RIR 3) holds or progresses", () => {
		const p = prescribe(input(curls, { targetRir: 3 }));
		expect(top(p)).toBeGreaterThanOrEqual(16);
	});

	test("bench 50 × 8 → 10 reps next time: lighter, and the reason says so", () => {
		const bench = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8 },
					{ kg: 50, reps: 8 },
				],
				{ repMin: 5, repMax: 8, targetRir: 4 },
			),
		]);
		const plan = { repMin: 6, repMax: 10, role: "main" as const };
		const p = prescribe(input(bench, plan, { loadType: "barbell" }));
		// Read at RIR 4: 50 × (1 + 12/30) = 70; 10 reps at RIR 4 → 47.7 → 47.5 (was 42.5).
		expect(p.sets[0]).toEqual({ kg: 47.5, reps: 10 });
		expect(p.text).toBe(
			"Ramp-in: 10 reps at RIR 4 from e1RM 70 kg · No effort rating: assumed about 4 reps in reserve as planned · More reps next time (10 vs 8), so slightly lighter",
		);
		setLocaleResolver(() => "sv");
		expect(prescribe(input(bench, plan, { loadType: "barbell" })).text).toBe(
			"Upptrappning: 10 reps på RIR 4 utifrån e1RM 70 kg · Ingen ansträngning angiven: räknade med ungefär 4 reps kvar enligt planen · Fler reps nästa gång (10 mot 8), därför lite lättare",
		);
	});

	test("15-rep sets past Epley's range still get a load: last time's", () => {
		const raises = fold([
			exposure(
				1,
				[
					{ kg: 14, reps: 15 },
					{ kg: 14, reps: 15 },
				],
				{ repMin: 12, repMax: 15, targetRir: 4 },
			),
		]);
		const p = prescribe(input(raises, { repMin: 12, repMax: 15 }));
		expect(p.sets).toEqual([
			{ kg: 14, reps: 15 },
			{ kg: 14, reps: 15 },
		]);
	});
});

describe("estimates stay honest", () => {
	test("a rated set at RIR 0 still drives the estimate as before", () => {
		const s = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8, rir: 0 },
					{ kg: 50, reps: 8, rir: 0 },
				],
				{ repMin: 5, repMax: 8, targetRir: 4 },
			),
		]);
		expect(e1rmPoints(s)[0].e1rm).toBeCloseTo(63.3, 1);
		// Much harder than planned: no hold, the e1RM sets the load (8 at RIR 4 → 45).
		const p = prescribe(
			input(s, { repMin: 5, repMax: 8 }, { loadType: "barbell" }),
		);
		expect(p.sets[0]).toEqual({ kg: 45, reps: 8 });
		expect(p.reason.notes).toBeUndefined();
	});

	test("a missed-reps set doesn't inflate the estimate or hold the load", () => {
		const s = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8 },
					{ kg: 50, reps: 6 },
				],
				{ repMin: 8, repMax: 8, targetRir: 4 },
			),
		]);
		// Prescribing: 8 reps at the assumed RIR 4 = 70 (the missed set reads as plain Epley: 60).
		// Plateau, trend and record checks read the logged effort only: plain Epley, 63.3.
		expect(e1rmPoints(s, ANY)[0].e1rm).toBe(70);
		expect(e1rmPoints(s)[0].e1rm).toBe(63.3);
		const missed = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 6 },
					{ kg: 50, reps: 6 },
				],
				{ repMin: 8, repMax: 8, targetRir: 4 },
			),
		]);
		expect(e1rmPoints(missed)[0].e1rm).toBe(e1rm(50, 6) as number);
		const p = prescribe(
			input(missed, { repMin: 8, repMax: 8 }, { loadType: "barbell" }),
		);
		// 60 → 8 at RIR 4 → 42.9 → 42.5; not held, since the sets fell short.
		expect(p.sets[0].kg).toBe(42.5);
		expect(p.text).toContain(
			"No effort rating and reps short: assumed close to failure",
		);
	});

	test("without a target RIR, unrated sets read as plain Epley", () => {
		const s = fold([
			exposure(1, [{ kg: 50, reps: 8 }], {
				repMin: 8,
				repMax: 8,
				targetRir: null,
			}),
		]);
		expect(e1rmPoints(s)[0].e1rm).toBe(Math.round(e1rm(50, 8)! * 10) / 10);
	});
});

describe("rated or high-rep sets past Epley's range (reps + RIR > 12)", () => {
	// [kg, reps, rated RIR, plan]: a 12-rep set rated Hard (1) or Easy (4), and 15-rep sets.
	const cases: [string, number, number, number | null, number, number][] = [
		["12 reps, rated Hard (RIR 1)", 16, 12, 1, 10, 12],
		["12 reps, rated Easy (RIR 4)", 16, 12, 4, 10, 12],
		["15 reps, rated Hard (RIR 1)", 14, 15, 1, 12, 15],
		["15 reps, rated Easy (RIR 4)", 14, 15, 4, 12, 15],
		["15 reps, unrated", 14, 15, null, 12, 15],
	];
	for (const [name, kg, reps, rir, repMin, repMax] of cases)
		for (const phase of ["ramp_in", "build"] as const)
			for (const targetRir of [1, 2, 4])
				test(`${name}, ${phase}, next at RIR ${targetRir}`, () => {
					const state = fold([
						exposure(
							1,
							[
								{ kg, reps, rir },
								{ kg, reps, rir },
							],
							{ repMin, repMax, targetRir: rir ?? 4 },
						),
					]);
					const p = prescribe(
						input(state, { repMin, repMax, targetRir }, { phase }),
					);
					// A load, never "pick a weight".
					expect(p.text).not.toContain("pick a weight");
					const next = top(p);
					expect(next).not.toBeNull();
					expect(next ?? 0).toBeGreaterThan(0);
					// Never above what was done for the same reps at the same (or an easier) effort.
					if (rir != null && targetRir >= rir && p.sets[0].reps >= reps)
						expect(next ?? 0).toBeLessThanOrEqual(kg);
				});

	test("the cap is for prescribing only: stored values and trends stay honest", () => {
		// Stored e1RM / PRs (e1rm) give nothing past the cap; the prescription reads the cap.
		expect(e1rm(16, 12, 1)).toBeNull();
		expect(e1rm(14, 15, null)).toBeNull();
		// 16 × (1 + 12/30) = 22.4
		expect(prescriptionE1rm(16, 12, 1)).toBeCloseTo(22.4, 5);
		expect(prescriptionE1rm(14, 15, 4)).toBeCloseTo(19.6, 5);
		// Within the range it's plain Epley with the RIR.
		expect(prescriptionE1rm(50, 8, 2)).toBe(e1rm(50, 8, 2));
		const state = fold([
			exposure(1, [{ kg: 14, reps: 15, rir: 2 }], {
				repMin: 12,
				repMax: 15,
				targetRir: 2,
			}),
		]);
		// Plateau and trend checks: no point past the cap (reps progress there isn't a plateau).
		expect(e1rmPoints(state)).toEqual([]);
		expect(e1rmPoints(state, ANY).map((x) => x.e1rm)).toEqual([19.6]);
	});
});

describe("only a straight set done as planned, recently and unrated, is read generously", () => {
	// A main lift in a build week, RPE mode: 3 × 5 at RIR 2 last time, 100 kg ghost.
	const rpe = (sets: Done[], targetRir: number | null = 2, at = 1) =>
		fold([
			exposure(at, sets, {
				repMin: 5,
				repMax: 5,
				targetRir,
				targetSets: sets.length,
				mode: "rpe",
			}),
		]);
	const build = {
		repMin: 5,
		repMax: 5,
		targetRir: 2,
		sets: 3,
		role: "main" as const,
	};
	const over = { loadType: "barbell" as const, phase: "build" as const };
	const next = (state: LiftState, o: Partial<PrescribeInput> = {}) =>
		prescribe(input(state, build, { ...over, ...o }));
	const x3 = (d: Done): Done[] => [d, d, d];

	test("failure sets count as RIR 0 and don't hold the load", () => {
		const p = next(rpe(x3({ kg: 100, reps: 5, setType: "failure" })));
		// 100 × (1 + 5/30) = 116.7; 5 at RIR 2 → 94.6 → 92.5, as before the fix.
		expect(p.sets[0]).toEqual({ kg: 92.5, reps: 5 });
		expect(p.reason.notes).toBeUndefined();
	});

	test("an AMRAP set counts as RIR 0, not at the plan's RIR", () => {
		const p = next(
			rpe([
				{ kg: 100, reps: 5, rir: 2 },
				{ kg: 100, reps: 5, rir: 2 },
				{ kg: 100, reps: 8, setType: "amrap" },
			]),
		);
		// 100 × (1 + 8/30) = 126.7; 5 at RIR 2 → 102.7 → 102.5, as before the fix.
		expect(p.sets[0]).toEqual({ kg: 102.5, reps: 5 });
		expect(p.text).not.toContain("No effort rating");
	});

	test("drop sets are left out of the estimate", () => {
		const s = rpe([
			{ kg: 100, reps: 5, rir: 2 },
			{ kg: 95, reps: 12, setType: "drop" },
		]);
		// 100 × (1 + 7/30) = 123.3; counted, the 95 × 12 drop set would read 95 × 1.4 = 133.
		expect(e1rmPoints(s, ANY).map((x) => x.e1rm)).toEqual([123.3]);
	});

	test("a load raised by hand past the ghost: no assumed effort, no hold", () => {
		// Ghost 50 × 8 at RIR 4, loaded to 60 × 8, unrated; ramp week 3 asks for RIR 3.
		const hand = fold([
			exposure(
				1,
				[
					{ kg: 60, reps: 8, targetKg: 50 },
					{ kg: 60, reps: 8, targetKg: 50 },
				],
				{ repMin: 6, repMax: 8, targetRir: 4 },
			),
		]);
		const p = prescribe(
			input(
				hand,
				{ repMin: 6, repMax: 8, targetRir: 3 },
				{ loadType: "barbell" },
			),
		);
		// Plain Epley: 60 × (1 + 8/30) = 76; 8 at RIR 3 → 55.6 → 55, as before the fix.
		expect(p.sets[0]).toEqual({ kg: 55, reps: 8 });
		expect(p.text).not.toContain("No effort rating");
		// Within rounding of the ghost it still counts as the ghost.
		const same = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8, targetKg: 49.9 },
					{ kg: 50, reps: 8, targetKg: 49.9 },
				],
				{ repMin: 6, repMax: 8, targetRir: 4 },
			),
		]);
		expect(
			prescribe(
				input(
					same,
					{ repMin: 6, repMax: 8, targetRir: 3 },
					{ loadType: "barbell" },
				),
			).sets[0].kg,
		).toBe(50);
	});

	test("rated harder than planned: the ratings drive the load, no hold", () => {
		// An RPE top set at RIR 2, done 100 × 5 and rated RIR 1.
		const p = next(rpe(x3({ kg: 100, reps: 5, rir: 1 })));
		// 100 × (1 + 6/30) = 120; 5 at RIR 2 → 97.3 → 95, as before the fix.
		expect(p.sets[0]).toEqual({ kg: 95, reps: 5 });
		expect(p.reason.notes).toBeUndefined();
	});

	test("every set rated as planned: the same load again", () => {
		const p = next(rpe(x3({ kg: 100, reps: 5, rir: 2 })));
		expect(p.sets[0]).toEqual({ kg: 100, reps: 5 });
	});

	test("no target RIR: compared with the default RIR 2, not taken as met", () => {
		// One set rated RIR 0 (two harder than the default), two unrated.
		const s = rpe(
			[
				{ kg: 100, reps: 5, rir: 0 },
				{ kg: 100, reps: 5 },
				{ kg: 100, reps: 5 },
			],
			null,
		);
		expect(next(s).text).not.toContain("kept at");
		// Unrated at the default effort: held for the same reps at RIR 2...
		const ok = rpe(x3({ kg: 100, reps: 5 }), null);
		expect(next(ok).sets[0].kg).toBeGreaterThanOrEqual(100);
		// ...but not when the plan now asks for more in reserve than the default.
		const easier = prescribe(
			input(ok, { ...build, targetRir: 3 }, { ...over }),
		);
		expect(easier.text).not.toContain("kept at");
	});

	test("an exposure older than three weeks isn't held", () => {
		const s = rpe(x3({ kg: 100, reps: 5 }));
		const at = s.exposures[0].at;
		expect(next(s, { now: at + 5 * DAY }).sets[0].kg).toBeGreaterThanOrEqual(
			100,
		);
		const old = next(s, { now: at + 22 * DAY });
		expect(old.sets[0].kg).toBeLessThan(100);
		expect(old.text).not.toContain("kept at");
	});

	test("after a break, the comeback ramp isn't held at the pre-break load", () => {
		// 80 × 8 rated RIR 0 before the break, then the programme's ramp-in starts.
		const pre = fold([
			exposure(
				1,
				[
					{ kg: 80, reps: 8, rir: 0 },
					{ kg: 80, reps: 8, rir: 0 },
				],
				{ repMin: 6, repMax: 8, targetRir: null, mode: "lp" },
			),
		]);
		const at = pre.exposures[0].at;
		const ramp = { repMin: 6, repMax: 8, targetRir: 4, role: "main" as const };
		const p = prescribe(
			input(pre, ramp, {
				loadType: "barbell",
				now: at + 120 * DAY,
				rampStartAt: at + 110 * DAY,
			}),
		);
		// 80 × (1 + 8/30) = 101.3; 8 at RIR 4 → 72.4 → 70, as before the fix.
		expect(p.sets[0]).toEqual({ kg: 70, reps: 8 });
		// Unrated and only a week before the ramp started: still not held.
		const unrated = fold([
			exposure(
				1,
				[
					{ kg: 80, reps: 8 },
					{ kg: 80, reps: 8 },
				],
				{ repMin: 6, repMax: 8, targetRir: 4 },
			),
		]);
		const q = prescribe(
			input(unrated, ramp, {
				loadType: "barbell",
				now: at + 10 * DAY,
				rampStartAt: at + 7 * DAY,
			}),
		);
		expect(q.sets[0].kg).toBeLessThan(80);
		expect(q.text).not.toContain("kept at");
	});
});

describe("loads the lifter chose, and the floor's limits", () => {
	test("raising set 1 and the later sets following it: the whole exposure reads as logged", () => {
		// Ghost 50 × 8 at RIR 4; set 1 typed as 60 and sets 2 and 3 done with the 60 they show
		// (src/lib/workout.ts ghostOf, display only: their stored target stays 50). All unrated;
		// ramp week 3 asks for RIR 3.
		const s = fold([
			exposure(
				1,
				[
					{ kg: 60, reps: 8, targetKg: 50 },
					{ kg: 60, reps: 8, targetKg: 50 },
					{ kg: 60, reps: 8, targetKg: 50 },
				],
				{ repMin: 6, repMax: 8, targetRir: 4 },
			),
		]);
		const p = prescribe(
			input(
				s,
				{ repMin: 6, repMax: 8, targetRir: 3, sets: 3, role: "main" },
				{ loadType: "barbell" },
			),
		);
		// Plain Epley: 60 × (1 + 8/30) = 76; 8 at RIR 3 → 55.6 → 55, as before the fix.
		expect(p.sets[0]).toEqual({ kg: 55, reps: 8 });
		expect(p.text).not.toContain("No effort rating");
		expect(p.text).not.toContain("kept at");
	});

	test("the floor never holds a load for more reps than the fewest done", () => {
		// A free session (default 8–12 at RIR 2): 3 × 100 × 8, unrated, no ghost loads.
		const free = (targetKg: number | null) =>
			fold([
				exposure(
					1,
					[100, 100, 100].map((kg) => ({
						kg,
						reps: 8,
						targetKg,
						targetReps: null,
					})),
					{ repMin: 8, repMax: 12, targetRir: 2, mode: "rpe" },
				),
			]);
		const routine = {
			repMin: 8,
			repMax: 12,
			targetRir: 2,
			sets: 3,
			role: "main" as const,
		};
		const over = { loadType: "barbell" as const, phase: "build" as const };
		const p = prescribe(input(free(null), routine, over));
		// 100 × (1 + 8/30) = 126.7; 12 at RIR 2 → 86.4 → 85, as before the fix (not 100 × 12).
		expect(p.sets[0]).toEqual({ kg: 85, reps: 12 });
		expect(p.text).not.toContain("kept at");
		// With ghost loads too: 8 reps done, so 12 aren't held at 100.
		const g = prescribe(input(free(100), routine, over));
		expect(g.sets[0].reps).toBe(12);
		expect(g.sets[0].kg ?? 0).toBeLessThan(100);
		expect(g.text).not.toContain("kept at");
	});

	test("a set with no ghost load gets no assumed effort", () => {
		// 60 × 8 taken to failure but logged as a plain unrated set, the load picked by the lifter.
		const s = fold([
			exposure(1, [{ kg: 60, reps: 8, targetKg: null }], {
				repMin: 6,
				repMax: 8,
				targetRir: 4,
			}),
		]);
		const p = prescribe(
			input(
				s,
				{ repMin: 6, repMax: 8, targetRir: 2, sets: 1, role: "main" },
				{ loadType: "barbell", phase: "build" },
			),
		);
		// Plain Epley: 60 × (1 + 8/30) = 76; 8 at RIR 2 → 57 → 55 (read at RIR 4 it was 62.5).
		// The floor still holds the load done, and never more.
		expect(p.sets[0]).toEqual({ kg: 60, reps: 8 });
		expect(p.text).not.toContain("No effort rating");
		expect(p.text).toContain("kept at 60 kg");
	});

	test("a pyramid with no ghost loads is held at its lightest load, never raised", () => {
		const s = fold([
			exposure(
				1,
				[60, 70, 80].map((kg) => ({ kg, reps: 8, targetKg: null })),
				{ repMin: 6, repMax: 8, targetRir: 4 },
			),
		]);
		const p = prescribe(
			input(
				s,
				{ repMin: 6, repMax: 8, targetRir: 4, sets: 3, role: "main" },
				{ loadType: "barbell" },
			),
		);
		// 80 × (1 + 8/30) = 101.3; 8 at RIR 4 → 72.4 → 70, as before the fix (not 3 × 80).
		expect(p.sets.map((x) => x.kg)).toEqual([70, 70, 70]);
		expect(p.text).not.toContain("kept at");
	});

	test("the owner's sets (no ghost loads): curls hold 16, bench 50 × 8 → 42.5 × 10", () => {
		const curls = fold([
			exposure(
				1,
				[16, 16].map((kg) => ({ kg, reps: 12, targetKg: null })),
				{ repMin: 10, repMax: 12, targetRir: 4 },
			),
		]);
		const c = prescribe(input(curls));
		expect(c.sets).toEqual([
			{ kg: 16, reps: 12 },
			{ kg: 16, reps: 12 },
		]);
		expect(c.text).toContain("kept at 16 kg");
		const bench = fold([
			exposure(
				1,
				[50, 50].map((kg) => ({ kg, reps: 8, targetKg: null })),
				{ repMin: 5, repMax: 8, targetRir: 4 },
			),
		]);
		const b = prescribe(
			input(
				bench,
				{ repMin: 6, repMax: 10, role: "main" },
				{ loadType: "barbell" },
			),
		);
		// Plain Epley: 50 × (1 + 8/30) = 63.3; 10 at RIR 4 → 43.2 → 42.5. More reps, so lighter.
		expect(b.sets[0]).toEqual({ kg: 42.5, reps: 10 });
		expect(b.text).toContain("More reps next time (10 vs 8)");
	});
});

describe("safety rules still cut", () => {
	const row = fold([
		exposure(
			1,
			[
				{ kg: 40, reps: 10 },
				{ kg: 40, reps: 10 },
			],
			{ repMin: 6, repMax: 10, targetRir: 4 },
		),
	]);
	const plan = { repMin: 6, repMax: 10, role: "secondary" as const };
	const over = { loadType: "barbell" as const };

	test("held at the load just done, then low readiness takes 5 % and a set", () => {
		expect(prescribe(input(row, plan, over)).sets[0].kg).toBe(40);
		const low = prescribe(input(row, plan, { ...over, readiness: "low" }));
		expect(low.sets).toEqual([{ kg: 37.5, reps: 10 }]);
	});

	test("a planned deload still drops to 95 %", () => {
		const p = prescribe(input(row, plan, { ...over, phase: "deload" }));
		expect(p.mode).toBe("deload");
		expect(p.sets[0].kg).toBe(37.5);
	});

	test("a reactive deload still drops", () => {
		const p = prescribe(
			input(row, plan, { ...over, phase: "build", reactiveDeload: true }),
		);
		expect(p.mode).toBe("deload");
		expect(p.sets[0].kg).toBeLessThan(40);
	});

	test("a plan that eases the target RIR isn't held", () => {
		const p = prescribe(input(row, { ...plan, targetRir: 5 }, over));
		expect(p.sets[0].kg).toBeLessThan(40);
	});
});

describe("property: done as prescribed → never lighter for the same reps", () => {
	const kinds = new Set<string>();
	for (const days of [3, 4, 5, 6] as const)
		for (const s of TEMPLATES[days])
			for (const slot of s.slots) {
				if (slot.loadType === "bodyweight" || slot.loadType === "band")
					continue;
				const key = `${slot.reps.join("-")}|${slot.role}|${slot.loadType}|${Boolean(slot.isolation)}|${Boolean(slot.spinal)}`;
				if (kinds.has(key)) continue;
				kinds.add(key);
				for (const ramp of [2, 3] as const)
					for (const startKg of [10, 22.5, 40, 61.5, 100])
						for (const baseline of [null, startKg * 1.3])
							for (const rated of [null, 0, -1] as const)
								test(`${key} ramp ${ramp} start ${startKg} baseline ${baseline} rated ${rated ?? "no"}`, () => {
									simulate({
										rated,
										reps: slot.reps,
										role: slot.role,
										loadType: slot.loadType,
										isolation: Boolean(slot.isolation),
										spinal: Boolean(slot.spinal),
										ramp,
										startKg,
										baseline,
									});
								});
			}

	/**
	 * `rated`: null leaves every set unrated (the floor's case); 0 rates them at the planned RIR,
	 * -1 one rep harder. Rated, nothing is assumed about the effort: the e1RM reads the logged
	 * one, and the only floor is a load done with enough in reserve (proven).
	 */
	function simulate(o: {
		rated: null | 0 | -1;
		reps: [number, number];
		role: "main" | "secondary" | "accessory";
		loadType: LoadType;
		isolation: boolean;
		spinal: boolean;
		ramp: 2 | 3;
		startKg: number;
		baseline: number | null;
	}) {
		let state = emptyLiftState();
		let prev: { kg: number; reps: number; rir: number } | null = null;
		let heaviest = 0;
		let i = 0;
		// Ramp-in and the build, twice a week; the deload week intends a cut and is left out.
		const weeks = comebackSpecs(o.ramp).filter((w) => w.phase !== "deload");
		for (const w of weeks)
			for (let session = 0; session < 2; session++) {
				const raw = o.isolation ? w.rirIsolation : w.rirCompound;
				const rir = o.spinal ? Math.max(SPINAL_MIN_RIR, raw) : raw;
				const plan = {
					sets: w.phase === "ramp_in" ? 2 : 3,
					repMin: o.reps[0],
					repMax: o.reps[1],
					targetRir: rir,
					targetLoadKg: null,
					role: o.role,
				};
				const p = prescribe(
					input(state, plan, {
						loadType: o.loadType,
						phase: w.phase,
						loadMultiplier: w.loadMultiplier,
						baselineE1rm: o.baseline,
						lowerBody: o.spinal,
					}),
				);
				const kg: number = top(p) ?? prev?.kg ?? o.startKg;
				const reps = p.sets[0].reps;
				if (o.rated == null) {
					if (prev && reps <= prev.reps)
						expect({ week: w.week, session, kg }).toEqual({
							week: w.week,
							session,
							kg: Math.max(kg, prev.kg),
						});
				} else {
					// Rated as planned, and the plan doesn't ease off: never lighter for the same reps.
					if (o.rated === 0 && prev && reps <= prev.reps && rir <= prev.rir)
						expect(kg).toBeGreaterThanOrEqual(prev.kg);
					// No assumed effort, and the floor never goes past a load already done.
					for (const n of p.reason.notes ?? []) {
						expect(n.code).toBe("proven");
						expect(kg).toBeLessThanOrEqual(heaviest);
					}
					const inRange = state.exposures.every((e) =>
						e.sets.every((x) => (x.reps ?? 0) + (x.rir ?? 0) <= 12),
					);
					if (inRange)
						expect(e1rmPoints(state, ANY)).toEqual(e1rmPoints(state));
				}
				const logged = o.rated == null ? null : Math.max(0, rir + o.rated);
				// Done exactly as prescribed: unrated, or rated at or harder than planned.
				i++;
				state = advanceLiftState(
					state,
					exposure(
						i,
						p.sets.map((s) => ({
							kg: s.kg ?? kg,
							reps: s.reps,
							rir: logged,
							targetReps: s.reps,
						})),
						{
							repMin: plan.repMin,
							repMax: plan.repMax,
							targetRir: rir,
							targetSets: p.sets.length,
							mode: p.mode,
						},
					),
				);
				prev = { kg, reps, rir };
				heaviest = Math.max(heaviest, kg);
			}
	}
});
