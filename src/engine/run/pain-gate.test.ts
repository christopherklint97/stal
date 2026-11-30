import { describe, expect, test } from "bun:test";
import {
	escalate,
	gateOf,
	needsPhysio,
	regionOfArea,
	rising,
} from "./pain-gate.ts";

const after = (
	score: number,
	extra: { limp?: boolean; swelling?: boolean } = {},
) => ({
	score,
	area: "knee" as const,
	limp: extra.limp ?? false,
	swelling: extra.swelling ?? false,
});

describe("pain gate (02 §4.5, §8.5)", () => {
	test("no check-in: no gate", () => {
		expect(gateOf({ after: null, morning: null, baseline: 0 })).toBeNull();
	});

	test("green: ≤ 3 after the run and back to baseline next morning", () => {
		const g = gateOf({
			after: after(3),
			morning: { score: 1, area: null },
			baseline: 0,
		});
		expect(g?.gate).toBe("green");
		expect(g?.provisional).toBe(false);
	});

	test("after-run only is provisional until the morning check", () => {
		const g = gateOf({ after: after(2), morning: null, baseline: 0 });
		expect(g).toMatchObject({ gate: "green", provisional: true });
	});

	test("amber: 4–5 after, or the morning +2 over baseline", () => {
		expect(gateOf({ after: after(4), morning: null, baseline: 0 })?.gate).toBe(
			"amber",
		);
		expect(gateOf({ after: after(5), morning: null, baseline: 0 })?.gate).toBe(
			"amber",
		);
		const m = gateOf({
			after: after(1),
			morning: { score: 3, area: "knee" },
			baseline: 1,
		});
		expect(m).toMatchObject({ gate: "amber", codes: ["morning_up"] });
	});

	test("red: over 5, limp, swelling, or the morning +3 over baseline", () => {
		expect(gateOf({ after: after(6), morning: null, baseline: 0 })?.gate).toBe(
			"red",
		);
		expect(
			gateOf({ after: after(1, { limp: true }), morning: null, baseline: 0 })
				?.gate,
		).toBe("red");
		expect(
			gateOf({
				after: after(1, { swelling: true }),
				morning: null,
				baseline: 0,
			})?.gate,
		).toBe("red");
		expect(
			gateOf({
				after: after(2),
				morning: { score: 4, area: "knee" },
				baseline: 1,
			})?.gate,
		).toBe("red");
	});

	test("green after the run can turn amber the next morning", () => {
		const first = gateOf({ after: after(2), morning: null, baseline: 0 });
		const next = gateOf({
			after: after(2),
			morning: { score: 2, area: "knee" },
			baseline: 0,
		});
		expect(first?.gate).toBe("green");
		expect(next?.gate).toBe("amber");
	});

	test("rising scores over the week turn amber", () => {
		const trend = [
			{ day: 10, score: 0 },
			{ day: 12, score: 1 },
		];
		expect(rising([...trend, { day: 14, score: 2 }], 14)).toBe(true);
		expect(rising([...trend, { day: 14, score: 1 }], 14)).toBe(false);
		const g = gateOf({
			after: after(2),
			morning: null,
			baseline: 0,
			trend,
			day: 14,
		});
		expect(g).toMatchObject({ gate: "amber", codes: ["rising"] });
	});

	test("three ambers in 14 days count as red", () => {
		expect(escalate("amber", 20, [10])).toBe("amber");
		expect(escalate("amber", 20, [10, 15])).toBe("red");
		expect(escalate("amber", 30, [10, 15])).toBe("amber");
		expect(escalate("green", 20, [10, 15])).toBe("green");
	});

	test("two reds in 28 days: see a physio", () => {
		expect(needsPhysio([10], 20)).toBe(false);
		expect(needsPhysio([10, 20], 20)).toBe(true);
		expect(needsPhysio([10, 20], 38)).toBe(false);
	});

	test("run pain areas feed the lifting pain-flag regions", () => {
		expect(regionOfArea("knee")).toBe("knee");
		expect(regionOfArea("shin")).toBe("ankle");
		expect(regionOfArea("other")).toBeNull();
	});
});
