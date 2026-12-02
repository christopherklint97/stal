// The deload line, the change count and her last adjustment shown by "How your plan adapts".
import { describe, expect, test } from "bun:test";
import { en } from "#/i18n/en.ts";
import { sv } from "#/i18n/sv.ts";
import { changedCount, deloadText, healthLastAt } from "./adapt-text.ts";
import type { EngineChecks, ExerciseDecision } from "./api-types.ts";

const deload = (
	d: Partial<EngineChecks["deload"]>,
): EngineChecks["deload"] => ({
	recommend: false,
	agreeing: 0,
	of: 4,
	signals: [],
	blockedBy: null,
	dismissed: false,
	...d,
});

describe("deload line", () => {
	test("no signals: not needed, out of every signal", () => {
		expect(deloadText(en, deload({}))).toBe(
			"Deload: not needed (0 of 4 signals agree; it takes 2).",
		);
	});

	test("signals agree but a deload is already running: says so, never 'not needed'", () => {
		const text = deloadText(
			en,
			deload({ agreeing: 2, blockedBy: "deload_now" }),
		);
		expect(text).toContain("2 of 4");
		expect(text).toContain("already");
		expect(text).not.toContain("not needed");
	});

	test("each blocked reason has its own line, in both languages", () => {
		for (const blockedBy of ["deload_now", "ramp_in", "recent_deload"] as const)
			for (const m of [en, sv]) {
				const text = deloadText(m, deload({ agreeing: 3, blockedBy }));
				expect(text).toBe(
					m.adapt.rules.deloadBlocked[blockedBy]
						.replace("{n}", "3")
						.replace("{of}", "4"),
				);
			}
	});

	test("dismissed this week and suggested", () => {
		expect(deloadText(en, deload({ agreeing: 2, dismissed: true }))).toContain(
			"dismissed",
		);
		expect(deloadText(en, deload({ agreeing: 3, recommend: true }))).toBe(
			"Deload: suggested, 3 of 4 signals agree. It's your call on Today.",
		);
	});
});

describe("changes for next time", () => {
	const e = (
		did: [number | null, number],
		next: [number | null, number],
	): ExerciseDecision => ({
		exerciseId: "x",
		did: { kg: did[0], reps: did[1], sets: 3 },
		next: {
			mode: "double",
			kg: next[0],
			reps: next[1],
			sets: 3,
			reason: { code: "dp_hold" } as ExerciseDecision["next"]["reason"],
		} as ExerciseDecision["next"],
	});

	test("only a changed load or rep target counts", () => {
		expect(
			changedCount([
				e([80, 8], [82.5, 6]),
				e([60, 10], [60, 11]),
				e([20, 12], [20, 12]),
			]),
		).toBe(2);
		expect(changedCount([e([null, 15], [null, 15])])).toBe(0);
	});
});

describe("her last adjustment", () => {
	const h = {
		lastSessionAt: Date.parse("2026-12-01T10:00:00Z"),
		lastActivityAt: null,
		lastCheckinDate: "2026-12-02",
	};

	test("a check-in counts only while check-ins are on", () => {
		expect(healthLastAt(h, true)).toBe(Date.parse("2026-12-02T12:00:00"));
		expect(healthLastAt(h, false)).toBe(h.lastSessionAt);
		expect(
			healthLastAt(
				{
					lastSessionAt: null,
					lastActivityAt: null,
					lastCheckinDate: "2026-12-02",
				},
				false,
			),
		).toBeNull();
	});
});
