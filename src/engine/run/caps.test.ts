import { describe, expect, test } from "bun:test";
import {
	capFor,
	FIRST_RUN_ALLOWANCE,
	HARD_CAP,
	SPIKE_CAP,
	spikeOf,
} from "./caps.ts";

const D = 20_000;

describe("single-run cap (02 §4.3)", () => {
	test("first run ever: no reference, the first-run allowance applies", () => {
		const cap = capFor([], D);
		expect(cap.allowance).toBe(true);
		expect(cap.reference).toBeNull();
		expect(cap.maxMinutes).toBe(FIRST_RUN_ALLOWANCE.minutes);
		expect(cap.maxKm).toBe(FIRST_RUN_ALLOWANCE.km);
	});

	test("no runs in the last 30 days: old runs don't count, the allowance applies", () => {
		const cap = capFor([{ day: D - 31, minutes: 90, km: 15 }], D);
		expect(cap.allowance).toBe(true);
		expect(cap.maxMinutes).toBe(FIRST_RUN_ALLOWANCE.minutes);
	});

	test("+8 % over the longest run in 30 days, by time and by distance", () => {
		const cap = capFor(
			[
				{ day: D - 30, minutes: 50, km: 8 },
				{ day: D - 3, minutes: 40, km: 6 },
			],
			D,
		);
		expect(cap.allowance).toBe(false);
		expect(cap.reference).toEqual({ minutes: 50, km: 8 });
		expect(cap.maxMinutes).toBe(54);
		expect(cap.maxKm).toBeCloseTo(8.64, 5);
	});

	test("the cap never rounds up past the factor", () => {
		const cap = capFor([{ day: D - 1, minutes: 33.3, km: 4.71 }], D);
		expect(cap.maxMinutes).toBeLessThanOrEqual(33.3 * SPIKE_CAP);
		expect(cap.maxKm).toBeLessThanOrEqual(4.71 * SPIKE_CAP);
	});

	test("a run the same day doesn't lift that day's cap", () => {
		const cap = capFor(
			[
				{ day: D, minutes: 80, km: 12 },
				{ day: D - 2, minutes: 30, km: 5 },
			],
			D,
		);
		expect(cap.reference?.minutes).toBe(30);
	});

	test("no factor over the 10 % hard limit is accepted", () => {
		expect(() => capFor([], D, HARD_CAP + 0.01)).toThrow();
	});

	test("spikeOf flags a logged run over +8 %, by the worse measure", () => {
		const earlier = [{ day: D - 5, minutes: 40, km: 6 }];
		expect(spikeOf({ day: D, minutes: 43, km: 6.4 }, earlier)).toBeNull();
		const s = spikeOf({ day: D, minutes: 42, km: 7 }, earlier);
		expect(s?.by).toBe("distance");
		expect(s?.pct).toBeCloseTo(1 / 6, 5);
		expect(spikeOf({ day: D, minutes: 120, km: 20 }, [])).toBeNull();
	});
});
