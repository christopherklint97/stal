import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { suggestLoad } from "./suggest.ts";

const base = {
	repMax: 8,
	targetRir: 2,
	loadType: "barbell" as const,
	historyE1rms: [] as number[],
	lastTopKg: null,
	baselineE1rm: null,
};

describe("suggestLoad", () => {
	test("nothing to go on: calibrate", () => {
		expect(suggestLoad(base, DEFAULT_SETTINGS)).toEqual({
			weightKg: null,
			source: "none",
		});
	});

	test("from the baseline when there is no history", () => {
		// 150 / (1 + 10/30) = 112.5
		expect(
			suggestLoad({ ...base, baselineE1rm: 150 }, DEFAULT_SETTINGS),
		).toEqual({
			weightKg: 112.5,
			source: "baseline",
		});
	});

	test("history wins over the baseline (median of last three)", () => {
		const s = suggestLoad(
			{
				...base,
				baselineE1rm: 150,
				historyE1rms: [120, 140, 130, 135],
				lastTopKg: 100,
			},
			DEFAULT_SETTINGS,
		);
		// median(140, 130, 135) = 135 → 101.25 → rounded down to 100
		expect(s).toEqual({ weightKg: 100, source: "history" });
	});

	test("never more than 10 % over last session's top set", () => {
		const s = suggestLoad(
			{ ...base, historyE1rms: [200, 200, 200], lastTopKg: 100 },
			DEFAULT_SETTINGS,
		);
		expect(s.weightKg).toBe(110);
	});

	test("bodyweight exercises get no load", () => {
		expect(
			suggestLoad(
				{ ...base, loadType: "bodyweight", baselineE1rm: 100 },
				DEFAULT_SETTINGS,
			).weightKg,
		).toBeNull();
	});
});
