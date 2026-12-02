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

	test("a top set harder than RPE 8.5 is a stall even with all reps", () => {
		const s = fold([exposure(1, 80, [5, 5, 5], { rir: 1 })]);
		expect(s.stalls).toBe(1);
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
