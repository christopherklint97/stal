import { describe, expect, test } from "bun:test";
import { weekOf } from "./days.ts";
import {
	type CalRun,
	collisions,
	isHeavyLower,
	type LiftDay,
	scheduleWeek,
} from "./schedule.ts";

const W = weekOf(20_400); // Monday
const lift = (offset: number, heavyLower: boolean, name = "Lift"): LiftDay => ({
	day: W + offset,
	id: `l${offset}`,
	name,
	heavyLower,
	done: false,
});
const run = (
	key: string,
	type: CalRun["type"],
	day: number | null = null,
): CalRun => ({
	key,
	type,
	minutes: 30,
	day,
	done: false,
});
// Upper/lower ×2: Mon lower (squat), Tue upper, Thu lower (deadlift), Fri upper.
const lifts = [lift(0, true), lift(1, false), lift(3, true), lift(4, false)];

describe("collision rules (02 §3.2)", () => {
	test("no long or hard run in the 24 h before a heavy leg day", () => {
		const cs = collisions({
			week: W,
			lifts,
			runs: [run("a", "long", W + 2)],
			consecutiveOk: true,
		});
		expect(cs.map((c) => c.code)).toContain("hard_before_heavy");
		expect(cs.find((c) => c.code === "hard_before_heavy")?.severity).toBe(
			"hard",
		);
	});

	test("an easy run the day before legs is fine", () => {
		const cs = collisions({
			week: W,
			lifts,
			runs: [run("a", "easy", W + 2)],
			consecutiveOk: true,
		});
		expect(cs.filter((c) => c.severity === "hard")).toEqual([]);
	});

	test("hard run on a heavy leg day, back-to-back hard runs, two runs a day", () => {
		const codes = collisions({
			week: W,
			lifts,
			runs: [
				run("a", "quality", W),
				run("b", "long", W + 5),
				run("c", "quality", W + 6),
				run("d", "easy", W + 6),
			],
			consecutiveOk: true,
		}).map((c) => c.code);
		expect(codes).toContain("hard_on_heavy");
		expect(codes).toContain("hard_back_to_back");
		expect(codes).toContain("two_runs_one_day");
	});

	test("consecutive run days before quality unlocks; a week without a rest day", () => {
		const cs = collisions({
			week: W,
			lifts: [0, 1, 2, 3, 4].map((o) => lift(o, false)),
			runs: [run("a", "easy", W + 5), run("b", "easy", W + 6)],
			consecutiveOk: false,
		}).map((c) => c.code);
		expect(cs).toContain("consecutive_runs");
		expect(cs).toContain("no_rest_day");
	});

	test("soft: heavy legs within 48 h after the long run", () => {
		const cs = collisions({
			week: W,
			lifts: [lift(3, true)],
			runs: [run("a", "long", W + 1)],
			consecutiveOk: true,
		});
		expect(cs).toEqual([
			expect.objectContaining({ code: "heavy_after_long", severity: "soft" }),
		]);
	});

	test("heavy lower = main-role squat or deadlift", () => {
		expect(isHeavyLower([{ exerciseId: "Barbell_Squat", role: "main" }])).toBe(
			true,
		);
		expect(
			isHeavyLower([{ exerciseId: "Barbell_Squat", role: "secondary" }]),
		).toBe(false);
		expect(isHeavyLower([{ exerciseId: "Leg_Extensions", role: "main" }])).toBe(
			false,
		);
	});
});

describe("scheduleWeek", () => {
	test("places the runs without breaking a hard rule, long run at the weekend", () => {
		const s = scheduleWeek({
			week: W,
			today: W,
			lifts,
			runs: [run("e1", "easy"), run("e2", "easy"), run("l", "long")],
			consecutiveOk: false,
		});
		expect(s.dropped).toEqual([]);
		expect(s.collisions.filter((c) => c.severity === "hard")).toEqual([]);
		const long = s.runs.find((r) => r.key === "l");
		expect([W + 5, W + 6]).toContain(long?.day as number);
		// Lifts come first on a shared day.
		for (const d of s.days) {
			const kinds = d.items.map((i) => i.kind);
			expect(kinds.join()).not.toMatch(/run,lift/);
		}
	});

	test("missed runs shift: late in the week runs are dropped, never doubled", () => {
		const s = scheduleWeek({
			week: W,
			today: W + 5,
			lifts,
			runs: [run("e1", "easy"), run("e2", "easy"), run("l", "long")],
			consecutiveOk: false,
		});
		expect(s.dropped.length).toBe(2);
		// Easy runs are dropped before the long run.
		expect(s.dropped).not.toContain("l");
		const days = s.runs.filter((r) => r.day != null).map((r) => r.day);
		expect(new Set(days).size).toBe(days.length);
	});

	test("a user's move keeps its day and only warns", () => {
		const s = scheduleWeek({
			week: W,
			today: W,
			lifts,
			runs: [run("l", "long", W + 2), run("e1", "easy")],
			consecutiveOk: false,
		});
		expect(s.runs.find((r) => r.key === "l")?.day).toBe(W + 2);
		expect(s.collisions.map((c) => c.code)).toContain("hard_before_heavy");
		expect(s.dropped).toEqual([]);
	});

	test("a heavy leg day next Monday keeps Sunday free of the long run", () => {
		const s = scheduleWeek({
			week: W,
			today: W,
			lifts: [...lifts, lift(7, true)],
			runs: [run("e1", "easy"), run("l", "long")],
			consecutiveOk: false,
		});
		expect(s.runs.find((r) => r.key === "l")?.day).not.toBe(W + 6);
	});
});
