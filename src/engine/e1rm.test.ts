import { describe, expect, test } from "bun:test";
import { e1rm, e1rmOfSet, pctFor, rirOf, smoothedE1rm } from "./e1rm.ts";

describe("e1rm", () => {
	test("plain Epley when there is no RPE or RIR", () => {
		expect(e1rm(100, 5)).toBeCloseTo(116.667, 2);
		expect(e1rm(100, 10)).toBeCloseTo(133.333, 2);
	});

	test("a single to failure is the load itself", () => {
		expect(e1rm(140, 1)).toBe(140);
		expect(e1rm(140, 1, 0)).toBe(140);
	});

	test("RPE adds reps in reserve (RIR = 10 − RPE)", () => {
		// 5 reps @ RPE 8 = 7 reps to failure
		expect(e1rmOfSet({ weightKg: 100, reps: 5, rpe: 8 })).toBeCloseTo(
			100 * (1 + 7 / 30),
			6,
		);
		expect(e1rmOfSet({ weightKg: 100, reps: 5, rir: 2 })).toBeCloseTo(
			100 * (1 + 7 / 30),
			6,
		);
	});

	test("RIR wins over RPE when both are given", () => {
		expect(rirOf({ rpe: 9, rir: 3 })).toBe(3);
		expect(rirOf({ rpe: 7.5 })).toBe(2.5);
		expect(rirOf({})).toBeNull();
	});

	test("no estimate beyond 12 reps to failure or without load", () => {
		expect(e1rm(60, 13)).toBeNull();
		expect(e1rm(60, 10, 3)).toBeNull();
		expect(e1rm(60, 12)).not.toBeNull();
		expect(e1rm(0, 5)).toBeNull();
		expect(e1rm(null, 5)).toBeNull();
		expect(e1rm(100, 0)).toBeNull();
	});

	test("pctFor inverts Epley", () => {
		const est = e1rm(100, 6, 2) as number;
		expect(est * pctFor(6, 2)).toBeCloseTo(100, 6);
		expect(pctFor(1, 0)).toBe(1);
	});

	test("smoothed e1RM is the median of the last three", () => {
		expect(smoothedE1rm([])).toBeNull();
		expect(smoothedE1rm([100])).toBe(100);
		expect(smoothedE1rm([100, 110])).toBe(105);
		expect(smoothedE1rm([50, 100, 130, 110])).toBe(110);
	});
});
