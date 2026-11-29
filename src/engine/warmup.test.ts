import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { evenlySpaced, type WarmupInput, warmupPlan } from "./warmup.ts";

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

describe("evenlySpaced", () => {
	test("always ends on the heaviest step", () => {
		const list = [1, 2, 3, 4, 5];
		expect(evenlySpaced(list, 1)).toEqual([5]);
		expect(evenlySpaced(list, 2)).toEqual([3, 5]);
		expect(evenlySpaced(list, 3)).toEqual([2, 3, 5]);
		expect(evenlySpaced(list, 5)).toEqual(list);
		expect(evenlySpaced(list, 9)).toEqual(list);
	});
});

describe("warmupPlan", () => {
	test("heavy squat: empty bar ×8 then a ramp below the working weight", () => {
		const plan = warmupPlan(squat(), S);
		expect(plan.general).toBe(true);
		expect(plan.sets[0]).toEqual({ weightKg: 20, reps: 8, pct: null });
		// (140 − 20) / 20 = 6 → capped at 5 ramp sets; 5 reps at ≥ 85 % e1RM keeps the 90 % step
		const loads = plan.sets.map((s) => s.weightKg);
		expect(loads).toEqual([20, 55, 77.5, 97.5, 112.5, 125]);
		for (let i = 1; i < loads.length; i++)
			expect(loads[i]).toBeGreaterThan(loads[i - 1]);
		expect(Math.max(...loads)).toBeLessThan(140);
		// never more than 5 reps above 60 % (02 §1.5 rule 4)
		for (const s of plan.sets)
			if (s.weightKg > 0.6 * 140) expect(s.reps).toBeLessThanOrEqual(5);
	});

	test("upper-body steps are 15 kg; the 90 % step is dropped for sets of 8 far from max", () => {
		const plan = warmupPlan(
			squat({
				workingKg: 60,
				workingReps: 8,
				lowerBody: false,
				firstOfSession: false,
			}),
			S,
		);
		// n = ceil(40 / 15) = 3 from [40, 55, 70, 80] → 40, 70, 80 %; empty bar ×5 (not first)
		expect(plan.sets).toEqual([
			{ weightKg: 20, reps: 5, pct: null },
			{ weightKg: 25, reps: 5, pct: 0.4 },
			{ weightKg: 42.5, reps: 3, pct: 0.7 },
			{ weightKg: 47.5, reps: 2, pct: 0.8 },
		]);
		expect(plan.general).toBe(false);
	});

	test("a working weight near the bar gets one ramp set", () => {
		const plan = warmupPlan(squat({ workingKg: 30, lowerBody: false }), S);
		expect(plan.sets.map((s) => s.weightKg)).toEqual([20, 27.5]);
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

	test("dumbbells: steps of 25 % of the working weight, no empty-bar set", () => {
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
		// n = ceil((36 − 2) / 9) = 4 → 40, 55, 70, 80 % in 2 kg steps
		expect(plan.sets.map((s) => s.weightKg)).toEqual([14, 20, 26, 28]);
	});

	test("no working weight, no ramp", () => {
		expect(warmupPlan(squat({ workingKg: 0 }), S).sets).toEqual([]);
	});
});
