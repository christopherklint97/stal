import { describe, expect, test } from "bun:test";
import { loadStep, minLoad, plateBreakdown, roundLoad } from "./plates.ts";
import { DEFAULT_SETTINGS, withDefaults } from "./settings.ts";

const S = DEFAULT_SETTINGS;

describe("plateBreakdown", () => {
	test("100 kg on a 20 kg bar: 25 + 15 per side", () => {
		const b = plateBreakdown(100, S);
		expect(b.perSide).toEqual([25, 15]);
		expect(b.achievedKg).toBe(100);
		expect(b.shortKg).toBe(0);
	});

	test("uses the small plates for odd loads", () => {
		expect(plateBreakdown(62.5, S).perSide).toEqual([20, 1.25]);
		expect(plateBreakdown(142.5, S).perSide).toEqual([25, 25, 10, 1.25]);
		expect(plateBreakdown(22.5, S).perSide).toEqual([1.25]);
	});

	test("the empty bar and below", () => {
		expect(plateBreakdown(20, S)).toMatchObject({
			perSide: [],
			achievedKg: 20,
			belowBar: false,
		});
		expect(plateBreakdown(15, S)).toMatchObject({
			perSide: [],
			belowBar: true,
		});
	});

	test("respects limited stock and finds another exact combination", () => {
		const stock = withDefaults({
			plates: [
				{ kg: 25, pairs: 1 },
				{ kg: 20, pairs: 0 },
				{ kg: 15, pairs: 2 },
				{ kg: 10, pairs: 2 },
				{ kg: 5, pairs: 1 },
				{ kg: 2.5, pairs: 1 },
				{ kg: 1.25, pairs: 1 },
			],
		});
		const b = plateBreakdown(120, stock); // 50 per side, no 20s, one 25
		expect(b.perSide.reduce((a, p) => a + p, 0)).toBe(50);
		expect(b.shortKg).toBe(0);
		expect(b.perSide.filter((p) => p === 25).length).toBeLessThanOrEqual(1);
	});

	test("reports the shortfall when the load can't be made", () => {
		const few = withDefaults({ plates: [{ kg: 20, pairs: 1 }] });
		const b = plateBreakdown(100, few);
		expect(b.achievedKg).toBe(60);
		expect(b.shortKg).toBe(40);
	});

	test("a load between plate steps gets the heaviest load below it", () => {
		const b = plateBreakdown(101, S);
		expect(b.achievedKg).toBe(100);
		expect(b.shortKg).toBeCloseTo(1, 6);
	});
});

describe("roundLoad", () => {
	test("barbell rounds to 2.5 kg steps from the bar", () => {
		expect(loadStep("barbell", S)).toBe(2.5);
		expect(roundLoad(61.3, "barbell", S)).toBe(62.5);
		expect(roundLoad(61.2, "barbell", S, "down")).toBe(60);
		expect(roundLoad(5, "barbell", S)).toBe(20);
	});

	test("dumbbells, machines and cables use their own steps", () => {
		expect(roundLoad(23, "dumbbell", S)).toBe(22.5);
		expect(roundLoad(1, "dumbbell", S)).toBe(2.5);
		expect(roundLoad(47, "machine", S)).toBe(45);
		expect(roundLoad(31, "cable", S)).toBe(30);
		expect(minLoad("machine", S)).toBe(5);
	});
});
