import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { repsAt, type WarmupInput, warmupPlan } from "./warmup.ts";

const S = DEFAULT_SETTINGS;
const squat = (over: Partial<WarmupInput> = {}): WarmupInput => ({
	workingKg: 140,
	workingReps: 5,
	loadType: "barbell",
	mechanic: "compound",
	lowerBody: true,
	firstOfSession: true,
	firstForMuscle: true,
	...over,
});

describe("repsAt", () => {
	test("takes the reps of the nearest STEPS entry", () => {
		expect(repsAt(0.4)).toBe(5);
		expect(repsAt(0.64)).toBe(3);
		expect(repsAt(0.85)).toBe(2);
		expect(repsAt(0.9)).toBe(1);
	});
});

describe("warmupPlan", () => {
	test("heavy squat: empty bar ×8 then a ramp below the working weight", () => {
		const plan = warmupPlan(squat(), S);
		expect(plan.general).toBe(true);
		expect(plan.sets[0]).toEqual({ weightKg: 20, reps: 8, pct: null });
		// (126 − 20) / 20 → 6, capped at 5 ramp sets; 5 reps at ≥ 85 % e1RM tops out at 90 %
		const loads = plan.sets.map((s) => s.weightKg);
		expect(loads).toEqual([20, 40, 62.5, 82.5, 105, 125]);
		for (let i = 1; i < loads.length; i++)
			expect(loads[i]).toBeGreaterThan(loads[i - 1]);
		expect(Math.max(...loads)).toBeLessThan(140);
		// never more than 5 reps above 60 % (02 §1.5 rule 4)
		for (const s of plan.sets)
			if (s.weightKg > 0.6 * 140) expect(s.reps).toBeLessThanOrEqual(5);
	});

	test("62.5 kg bench for 8: even steps up to ~85 %, no 90 % step", () => {
		const plan = warmupPlan(
			squat({
				workingKg: 62.5,
				workingReps: 8,
				lowerBody: false,
				firstOfSession: false,
			}),
			S,
		);
		expect(plan.sets.map((s) => [s.weightKg, s.reps])).toEqual([
			[20, 5],
			[27.5, 5],
			[37.5, 4],
			[45, 3],
			[52.5, 2],
		]);
		expect(plan.general).toBe(false);
	});

	// Regression: the ramp once went 20, 25, 45, 50 for a 62.5 kg bench (a 20 kg jump, top at 80 %).
	for (const [workingKg, workingReps, lowerBody] of [
		[40, 8, false],
		[62.5, 8, false],
		[100, 5, false],
		[100, 8, true],
		[180, 5, true],
		[180, 3, false],
	] as const) {
		test(`${workingKg} kg × ${workingReps}: no jump over 20 %, top step 80–92 %`, () => {
			const loads = warmupPlan(
				squat({ workingKg, workingReps, lowerBody }),
				S,
			).sets.map((s) => s.weightKg);
			expect(loads[0]).toBe(20);
			for (let i = 1; i < loads.length; i++) {
				expect(loads[i]).toBeGreaterThan(loads[i - 1]);
				expect(loads[i] - loads[i - 1]).toBeLessThanOrEqual(0.2 * workingKg);
			}
			const top = loads[loads.length - 1] / workingKg;
			expect(top).toBeGreaterThanOrEqual(0.8);
			expect(top).toBeLessThanOrEqual(0.92);
		});
	}

	test("a working weight near the bar gets small steps", () => {
		const plan = warmupPlan(squat({ workingKg: 30, lowerBody: false }), S);
		expect(plan.sets.map((s) => s.weightKg)).toEqual([20, 22.5, 27.5]);
	});

	test("an already-warm muscle gets one set at ~60 %", () => {
		const plan = warmupPlan(
			squat({ firstForMuscle: false, firstOfSession: false }),
			S,
		);
		expect(plan.sets).toEqual([{ weightKg: 85, reps: 4, pct: 0.6 }]);
	});

	test("isolation lifts: one set of 10 at ~50 %", () => {
		const plan = warmupPlan(
			squat({
				workingKg: 40,
				mechanic: "isolation",
				loadType: "machine",
				lowerBody: true,
			}),
			S,
		);
		expect(plan.sets).toEqual([{ weightKg: 20, reps: 10, pct: 0.5 }]);
	});

	test("dumbbells: even steps from ~40 %, no empty-bar set", () => {
		const plan = warmupPlan(
			squat({
				workingKg: 36,
				workingReps: 10,
				loadType: "dumbbell",
				lowerBody: false,
			}),
			S,
		);
		expect(plan.sets.every((s) => s.pct !== null)).toBe(true);
		// 40 % → 85 % in jumps of at most 15 % of W, rounded to 2.5 kg
		expect(plan.sets.map((s) => s.weightKg)).toEqual([15, 20, 25, 30]);
	});

	test("no working weight, no ramp", () => {
		expect(warmupPlan(squat({ workingKg: 0 }), S).sets).toEqual([]);
	});
});
