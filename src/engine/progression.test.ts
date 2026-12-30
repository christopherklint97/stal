import { describe, expect, test } from "bun:test";
import {
	advanceLiftState,
	type Exposure,
	emptyLiftState,
	type LiftState,
	type PrescribeInput,
	prescribe,
} from "./progression.ts";
import { readinessLevel } from "./readiness.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 2);

const exposure = (
	i: number,
	kg: number,
	reps: number[],
	opts: Partial<Exposure> & { rir?: number | null; targetReps?: number } = {},
): Exposure => ({
	sessionId: `s${i}`,
	at: T0 + i * 3 * DAY,
	mode: opts.mode ?? "lp",
	targetSets: opts.targetSets ?? reps.length,
	repMin: opts.repMin ?? 5,
	repMax: opts.repMax ?? 5,
	targetRir: opts.targetRir ?? 2,
	sets: reps.map((r) => ({
		setType: "normal",
		kg,
		reps: r,
		rir: opts.rir === undefined ? 2 : opts.rir,
		targetReps: opts.targetReps ?? opts.repMax ?? 5,
		targetKg: kg,
	})),
});

const fold = (xs: Exposure[]): LiftState =>
	xs.reduce(advanceLiftState, emptyLiftState());

const main = (
	state: LiftState | undefined,
	over: Partial<PrescribeInput> = {},
): PrescribeInput => ({
	plan: {
		sets: 3,
		repMin: 5,
		repMax: 5,
		targetRir: 2,
		targetLoadKg: null,
		role: "main",
	},
	loadType: "barbell",
	lowerBody: false,
	phase: "build",
	state,
	baselineE1rm: 100,
	settings: DEFAULT_SETTINGS,
	// Three days after the last session.
	now: (state?.exposures.at(-1)?.at ?? 0) + 3 * 86_400_000,
	...over,
});

describe("linear progression (main lifts)", () => {
	test("adds 2.5 kg upper body after a met target, with a reason", () => {
		const p = prescribe(main(fold([exposure(1, 80, [5, 5, 5])])));
		expect(p.mode).toBe("lp");
		expect(p.sets).toEqual([
			{ kg: 82.5, reps: 5 },
			{ kg: 82.5, reps: 5 },
			{ kg: 82.5, reps: 5 },
		]);
		expect(p.text).toBe("+2.5 kg: hit 3×5 at RIR 2");
	});

	test("adds 5 kg on lower-body lifts", () => {
		const p = prescribe(
			main(fold([exposure(1, 100, [5, 5, 5])]), { lowerBody: true }),
		);
		expect(p.sets[0].kg).toBe(105);
	});

	test("repeats the weight after a miss and counts the stall", () => {
		const s = fold([exposure(1, 80, [5, 5, 5]), exposure(2, 82.5, [5, 4, 3])]);
		expect(s.stalls).toBe(1);
		const p = prescribe(main(s));
		expect(p.sets[0].kg).toBe(82.5);
		expect(p.reason).toMatchObject({ code: "lp_repeat", short: 3, stalls: 1 });
	});

	test("all reps done but too hard: same weight again, a stall only the second time", () => {
		const hard = (i: number, kg = 80) => exposure(i, kg, [5, 5, 5], { rir: 1 });
		const once = fold([hard(1)]);
		expect(once.stalls).toBe(0);
		const p = prescribe(main(once));
		expect(p.sets[0].kg).toBe(80);
		expect(p.text).toBe(
			"Same weight: all reps done, but the hardest set was close to failure",
		);
		expect(fold([hard(1), hard(2)]).stalls).toBe(1);
		expect(fold([hard(1), hard(2, 82.5)]).stalls).toBe(0);
		expect(prescribe(main(fold([hard(1), hard(2), hard(3)]))).mode).toBe("rpe");
	});

	test("a met target clears earlier stalls", () => {
		const s = fold([
			exposure(1, 80, [5, 5, 4]),
			exposure(2, 80, [5, 5, 5]),
			exposure(3, 82.5, [5, 5, 4]),
		]);
		expect(s.stalls).toBe(1);
		expect(prescribe(main(s)).mode).toBe("lp");
	});

	test("once switched to RPE mode it stays there", () => {
		const s = fold([
			exposure(1, 80, [5, 5, 4]),
			exposure(2, 80, [5, 5, 4]),
			exposure(3, 75, [5, 5, 5]),
		]);
		expect(s.stalls).toBe(2);
	});

	test("missed reps, then every rep done but hard: one stall, not two", () => {
		const s = fold([
			exposure(1, 80, [5, 5, 4]),
			exposure(2, 80, [5, 5, 5], { rir: 1 }),
		]);
		expect(s.stalls).toBe(1);
	});

	test("a missing set is named", () => {
		const s = fold([exposure(1, 80, [5, 5], { targetSets: 3, rir: 3 })]);
		expect(prescribe(main(s)).text).toBe(
			"Same weight: 1 set short last time (stall 1 of 2)",
		);
	});

	test("after 2 stalls switches to an RPE top set and −10 % back-offs", () => {
		const s = fold([
			exposure(1, 80, [5, 5, 5]),
			exposure(2, 82.5, [5, 4, 4]),
			exposure(3, 82.5, [5, 5, 4]),
		]);
		expect(s.stalls).toBe(2);
		const p = prescribe(main(s));
		expect(p.mode).toBe("rpe");
		expect(p.reason.code).toBe("lp_to_rpe");
		expect(p.sets).toHaveLength(3);
		const [top, ...back] = p.sets;
		for (const b of back) expect(b.kg).toBeLessThanOrEqual((top.kg ?? 0) * 0.9);
	});

	test("the first exposure after the ramp starts from the e1RM", () => {
		const s = fold([
			exposure(1, 70, [8, 8], { mode: "ramp", repMax: 8, repMin: 8, rir: 3 }),
		]);
		const p = prescribe(main(s));
		expect(p.reason.code).toBe("from_e1rm");
		expect(p.sets[0].kg).not.toBeNull();
	});

	test("calibrates without history or baseline", () => {
		const p = prescribe(main(undefined, { baselineE1rm: null }));
		expect(p.mode).toBe("calibrate");
		expect(p.sets.every((s) => s.kg == null)).toBe(true);
	});
});

const acc = (
	state: LiftState | undefined,
	over: Partial<PrescribeInput> = {},
) =>
	main(state, {
		plan: {
			sets: 3,
			repMin: 8,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
			role: "accessory",
		},
		loadType: "dumbbell",
		...over,
	});

describe("double progression", () => {
	const dp = (i: number, kg: number, reps: number[], rir = 2) =>
		exposure(i, kg, reps, {
			mode: "double",
			repMin: 8,
			repMax: 12,
			rir,
			targetReps: 12,
		});

	test("adds a rep per set until the top of the range", () => {
		const p = prescribe(acc(fold([dp(1, 20, [10, 9, 8])])));
		expect(p.mode).toBe("double");
		expect(p.sets).toEqual([
			{ kg: 20, reps: 11 },
			{ kg: 20, reps: 10 },
			{ kg: 20, reps: 9 },
		]);
	});

	test("adds load and drops to the bottom once every set hits the top", () => {
		const p = prescribe(acc(fold([dp(1, 20, [12, 12, 12])])));
		expect(p.sets[0]).toEqual({ kg: 22.5, reps: 8 });
		expect(p.text).toBe("+2.5 kg: hit 3×12 at RIR 2");
	});

	test("holds when total reps fell by more than one per set", () => {
		const p = prescribe(
			acc(fold([dp(1, 20, [11, 11, 10]), dp(2, 20, [9, 8, 7])])),
		);
		expect(p.reason).toMatchObject({ code: "dp_hold", dropped: 8 });
		expect(p.sets[0]).toEqual({ kg: 20, reps: 8 });
	});
});

describe("deloads and readiness", () => {
	test("reactive deload halves the sets at 95 % load", () => {
		const p = prescribe(
			main(fold([exposure(1, 100, [5, 5, 5])]), {
				reactiveDeload: true,
				plan: {
					sets: 4,
					repMin: 5,
					repMax: 5,
					targetRir: 2,
					targetLoadKg: null,
					role: "main",
				},
			}),
		);
		expect(p.mode).toBe("deload");
		expect(p.sets).toHaveLength(2);
		expect(p.sets[0].kg).toBe(95);
	});

	test("planned deload keeps the (already halved) planned sets", () => {
		const p = prescribe(
			main(fold([exposure(1, 100, [5, 5, 5])]), { phase: "deload" }),
		);
		expect(p.sets).toHaveLength(3);
		expect(p.reason).toEqual({ code: "deload", kind: "planned" });
	});

	test("low readiness removes at most one set and 5 %, never adds", () => {
		const base = main(fold([exposure(1, 80, [5, 5, 5])]));
		const normal = prescribe(base);
		const low = prescribe({ ...base, readiness: "low" });
		expect(low.sets).toHaveLength(normal.sets.length - 1);
		for (const [i, s] of low.sets.entries()) {
			expect(s.kg ?? 0).toBeLessThanOrEqual(normal.sets[i].kg ?? 0);
			expect(s.kg ?? 0).toBeGreaterThanOrEqual(
				(normal.sets[i].kg ?? 0) * 0.95 - 2.5,
			);
		}
		expect(low.text).toContain("low readiness");
	});

	test("a single-set exercise only loses load", () => {
		const p = prescribe({
			...acc(undefined, {
				plan: {
					sets: 1,
					repMin: 8,
					repMax: 12,
					targetRir: 2,
					targetLoadKg: null,
					role: "accessory",
				},
			}),
			readiness: "low",
		});
		expect(p.sets).toHaveLength(1);
	});

	test("readiness level: absolute and personal-baseline rules", () => {
		expect(readinessLevel({ sleep: 2, soreness: 4, stress: 4 }).level).toBe(
			"low",
		);
		expect(readinessLevel({ sleep: 4, soreness: 2, stress: 2 }).level).toBe(
			"normal",
		);
		const earlier = Array.from({ length: 6 }, (_, i) => ({
			sleep: 5,
			soreness: 1 + (i % 2),
			stress: 1,
		}));
		expect(
			readinessLevel({ sleep: 3, soreness: 3, stress: 3 }, earlier),
		).toMatchObject({ level: "low", reason: "baseline" });
	});
});

describe("a load already lifted with room to spare is never planned lighter", () => {
	const HEAVY = { repMin: 5, repMax: 8 };
	const LIGHT = { repMin: 8, repMax: 10 };
	const plan = (
		range: typeof HEAVY,
		role: "main" | "secondary" | "accessory",
		targetRir = 3,
		sets = 3,
	) => ({ ...range, role, targetRir, sets, targetLoadKg: null });
	/** Rated straight sets at the ghost load `told`. */
	const done = (
		i: number,
		kg: number,
		reps: number[],
		rirs: number[],
		range: { repMin: number; repMax: number },
		opts: { mode?: Exposure["mode"]; targetRir?: number; told?: number } = {},
	): Exposure => {
		const e = exposure(i, kg, reps, {
			...range,
			mode: opts.mode ?? "ramp",
			targetRir: opts.targetRir ?? 3,
		});
		return {
			...e,
			sets: e.sets.map((s, n) => ({
				...s,
				setType: "working",
				rir: rirs[n],
				targetKg: opts.told ?? kg,
			})),
		};
	};
	const easy = [4, 4, 4];

	test("the first build week starts at the heavy day's load, not the light days'", () => {
		const s = fold([
			done(1, 50, [10, 10], [4, 4], LIGHT),
			done(2, 60, [8, 8, 8], [4, 4, 2], HEAVY, { told: 50 }),
			done(3, 50, [10, 10, 10], easy, LIGHT),
		]);
		const p = prescribe(
			main(s, { plan: plan(HEAVY, "main"), baselineE1rm: null }),
		);
		expect(p.mode).toBe("lp");
		expect(p.sets[0]).toEqual({ kg: 60, reps: 8 });
		expect(p.text).toBe(
			"8 reps at RIR 3 · You did 60 kg × 8 with 4 reps in reserve recently",
		);
	});

	test("the heavy day isn't planned below what the light day lifted since", () => {
		const s = fold([
			done(1, 50, [8, 8, 8], easy, HEAVY, { mode: "lp" }),
			done(2, 60, [8, 8, 8], [2.5, 2.5, 2.5], LIGHT, { mode: "double" }),
		]);
		expect(prescribe(main(s, { plan: plan(HEAVY, "main") })).sets[0].kg).toBe(
			60,
		);
	});

	test("double progression starts the new load at least there too", () => {
		const s = fold([
			done(1, 60, [10, 10, 10], easy, LIGHT, { mode: "double" }),
			done(2, 70, [8, 8, 8], [2.5, 2.5, 2.5], HEAVY, { mode: "lp" }),
		]);
		const p = prescribe(main(s, { plan: plan(LIGHT, "secondary") }));
		expect(p.sets[0]).toEqual({ kg: 70, reps: 8 });
		expect(p.text).toContain("+10 kg: hit 3×10 at RIR 4 · You did 70 kg × 8");
	});

	test("a rated 15-rep lift doesn't get lighter week by week", () => {
		const range = { repMin: 12, repMax: 15 };
		const s = fold([
			done(1, 30, [15], [2], range, { targetRir: 4 }),
			done(2, 25, [15], [2.5], range, { targetRir: 4 }),
		]);
		const p = prescribe(
			main(s, {
				plan: plan(range, "accessory", 3, 1),
				loadType: "machine",
				phase: "ramp_in",
				baselineE1rm: null,
			}),
		);
		expect(p.sets[0].kg).toBe(25);
	});

	test("harder than planned, too few reps or sets, or unrated: not proven", () => {
		const next = (e: Exposure) =>
			prescribe(
				main(fold([e, done(2, 50, [10, 10, 10], easy, LIGHT)]), {
					plan: plan(HEAVY, "main"),
					baselineE1rm: null,
				}),
			).text;
		const ok = done(1, 60, [8, 8, 8], [3, 3, 3], HEAVY);
		expect(next(ok)).toContain("You did 60 kg");
		expect(next(done(1, 60, [8, 8, 8], [2, 2, 1], HEAVY))).not.toContain(
			"You did",
		);
		expect(next(done(1, 60, [8, 8, 6], [3, 3, 3], HEAVY))).not.toContain(
			"You did",
		);
		expect(next({ ...ok, targetSets: 4 })).not.toContain("You did");
		expect(
			next({ ...ok, sets: ok.sets.map((s) => ({ ...s, rir: null })) }),
		).not.toContain("You did 60 kg");
	});

	test("a worse session since then cancels it; so do three weeks", () => {
		const good = done(1, 60, [8, 8, 8], easy, HEAVY);
		const over = { plan: plan(HEAVY, "main"), baselineE1rm: null };
		const worse = fold([good, done(2, 57.5, [8, 8, 7], [1, 0, 0], HEAVY)]);
		expect(prescribe(main(worse, over)).text).not.toContain("You did");
		const s = fold([good]);
		const at = s.exposures[0].at;
		expect(
			prescribe(main(s, { ...over, now: at + 22 * DAY })).text,
		).not.toContain("You did");
	});

	test("deloads and lighter weeks still go lighter", () => {
		const s = fold([done(1, 60, [8, 8, 8], easy, HEAVY)]);
		const over = { plan: plan(HEAVY, "main") };
		expect(
			prescribe(main(s, { ...over, phase: "deload" })).sets[0].kg,
		).toBeLessThan(60);
		expect(
			prescribe(main(s, { ...over, phase: "ramp_in", loadMultiplier: 0.9 }))
				.text,
		).not.toContain("You did");
	});

	const first = (xs: Exposure[], over: Partial<PrescribeInput> = {}) =>
		prescribe(
			main(fold(xs), {
				plan: plan(HEAVY, "main"),
				baselineE1rm: null,
				...over,
			}),
		);

	test("near-failure at another load, or a set to failure, cancels it", () => {
		const good = done(1, 80, [8, 8, 8], [3, 3, 3], HEAVY);
		expect(first([good]).sets[0].kg).toBe(80);
		const heavier = done(2, 82.5, [4, 3, 3], [0, 0, 0], HEAVY);
		expect(first([good, heavier]).sets[0].kg).toBeLessThan(80);
		const lighter = done(2, 50, [11, 11, 11], [0, 0, 0], LIGHT);
		expect(first([good, lighter]).text).not.toContain("You did");
		const failed = done(2, 80, [4, 3, 3], [0, 0, 0], LIGHT);
		for (const s of failed.sets)
			Object.assign(s, { setType: "failure", rir: null });
		expect(first([good, failed]).text).not.toContain("You did");
	});

	test("two stalls still drop the load", () => {
		const good = done(1, 80, [8, 8, 8], [3, 3, 3], HEAVY, { mode: "lp" });
		const miss = (i: number) =>
			done(i, 82.5, [5, 4, 3], [0, 0, 0], HEAVY, { mode: "lp" });
		const p = first([good, miss(2), miss(3)]);
		expect(p.mode).toBe("rpe");
		expect(p.sets[0].kg).toBeLessThan(80);
	});

	test("a typo is never planned", () => {
		const p = first([
			done(1, 60, [8, 8, 8], [3, 3, 3], HEAVY),
			done(2, 160, [8, 8, 8], [3, 3, 3], LIGHT),
			done(3, 62.5, [8, 8, 8], [3, 3, 3], HEAVY, { mode: "lp" }),
		]);
		expect(p.sets[0].kg).toBe(65);
	});

	test("a typo is caught with only older sessions to compare with", () => {
		const old = done(1, 60, [8, 8, 8], [3, 3, 3], HEAVY);
		const typo = done(9, 160, [8, 8, 8], [3, 3, 3], LIGHT);
		expect(first([old, typo]).text).not.toContain("You did 160");
	});

	test("clearly weaker sessions cancel it, also without going near failure", () => {
		const good = done(1, 80, [8, 8, 8], [3, 3, 3], HEAVY);
		const weak = done(2, 60, [9, 9, 9], [2.5, 2.5, 2.5], LIGHT);
		expect(first([good, weak]).text).not.toContain("You did");
		const missed = done(2, 82.5, [3, 3, 3], [2, 2, 2], HEAVY, { mode: "lp" });
		expect(
			first([good, missed, { ...missed, at: missed.at + DAY }]).text,
		).not.toContain("You did");
	});

	test("a load taken lighter by hand since then isn't raised back", () => {
		const p = first([
			done(1, 70, [8, 8, 8], easy, HEAVY, { mode: "lp" }),
			done(2, 55, [8, 8, 8], easy, HEAVY, { mode: "lp", told: 72.5 }),
		]);
		expect(p.sets[0].kg).toBeLessThan(65);
	});

	test("one set, or a last set at failure, is too little proof", () => {
		const light = done(2, 50, [10, 10, 10], easy, LIGHT);
		const one = done(1, 60, [8], [4], HEAVY);
		expect(first([one, light]).text).not.toContain("You did");
		const spent = done(1, 60, [8, 8, 8], [4, 4, 0], HEAVY);
		expect(first([spent, light]).text).not.toContain("You did");
	});

	test("the health goal never raises a load", () => {
		const xs = [
			done(1, 60, [8, 8, 8], easy, HEAVY),
			done(2, 50, [10, 10, 10], easy, LIGHT),
		];
		expect(first(xs).text).toContain("You did 60 kg");
		expect(first(xs, { healthGoal: true }).text).not.toContain("You did");
	});
});

describe("double progression after a hard or a different day", () => {
	const plan = {
		sets: 3,
		repMin: 8,
		repMax: 10,
		role: "secondary" as const,
		targetRir: 2,
		targetLoadKg: null,
	};
	const dp = (i: number, reps: number[], over: Partial<Exposure> = {}) =>
		exposure(i, 60, reps, { mode: "double", repMin: 8, repMax: 10, ...over });

	test("fewer reps count only against the same kind of day", () => {
		const s = fold([
			exposure(1, 60, [8, 8, 8, 8], { repMin: 5, repMax: 8 }),
			dp(2, [9, 9, 9]),
		]);
		const p = prescribe(main(s, { plan }));
		expect(p.reason).toMatchObject({ code: "dp_add_reps", reps: [10, 10, 10] });
	});

	test("one set fewer isn't fewer reps", () => {
		const s = fold([dp(1, [9, 9, 9, 9]), dp(2, [9, 9, 9])]);
		expect(prescribe(main(s, { plan })).reason.code).toBe("dp_add_reps");
	});

	test("no rep more after a set to failure", () => {
		const s = fold([dp(1, [9, 9, 9], { rir: 0 } as Partial<Exposure>)]);
		const p = prescribe(main(s, { plan }));
		expect(p.sets.map((x) => x.reps)).toEqual([9, 9, 9]);
		expect(p.text).toBe(
			"Same weight and reps, last time was hard enough: aim for 9, 9, 9",
		);
	});
});
