// The walk-to-run path in the Health & energy week (research 05 §3.3) and the run plan's hold.
import { describe, expect, test } from "bun:test";
import { weekOf } from "../run/days.ts";
import { type PlanSettings, replay, weekRuns } from "../run/plan.ts";
import { adjustToday, type DayOption } from "./checkin.ts";
import { defaultHealthProfile, type HealthProfile } from "./profile.ts";
import {
	nextUp,
	type PlanInput,
	planWeek,
	type QueueItem,
	sortQueue,
} from "./week.ts";

const NOW = Date.parse("2026-11-30T08:00:00Z");

const profile = (): HealthProfile => ({
	...defaultHealthProfile(NOW),
	days: [0, 2, 4, 5],
	minutes: 45,
	activity: { days: 3, minutes: 40, strengthDays: 1, walk30: "yes" },
	runPath: true,
});

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
	profile: profile(),
	mode: "normal",
	weekStart: "2026-11-30",
	last: null,
	before: null,
	energyLow: false,
	maintenance: false,
	daysOff: null,
	...over,
});

const walkMinutes = (q: readonly QueueItem[]) =>
	q.filter((x) => x.kind === "aerobic").reduce((n, x) => n + x.minutes, 0);

describe("walk-run sessions in the week", () => {
	test("runs from the run plan take the place of walks", () => {
		const setup = planWeek(input({ run: { path: "setup", runMinutes: 0 } }));
		const active = planWeek(input({ run: { path: "active", runMinutes: 60 } }));
		expect(setup.reasons).toContain("RUN_PATH_AFTER_WALKING");
		expect(active.reasons).toContain("RUN_PATH_RUNS");
		expect(active.targets).toEqual(setup.targets);
		expect(walkMinutes(active.queue)).toBeLessThan(walkMinutes(setup.queue));
		expect(walkMinutes(active.queue)).toBeLessThanOrEqual(
			Math.max(0, active.targets.aerobicMin - 60) + 5,
		);
		// Held runs become walks of the same minutes, so the walks left are the same.
		const held = planWeek(input({ run: { path: "held", runMinutes: 60 } }));
		expect(held.reasons).toContain("RUN_PATH_HELD");
		expect(walkMinutes(held.queue)).toBe(walkMinutes(active.queue));
	});

	test("no run path: no run reasons", () => {
		const w = planWeek(input({ profile: { ...profile(), runPath: false } }));
		expect(w.reasons.some((r) => r.startsWith("RUN_PATH"))).toBe(false);
	});

	test("lift before run on a shared day; a run is only next up on its own day", () => {
		const item = (id: string, kind: QueueItem["kind"], day: 0 | 1 | 2) =>
			({
				id,
				kind,
				label: kind === "strength" ? "A" : null,
				minutes: 20,
				modality: kind === "run" ? "walk_run" : null,
				day,
				version: "full",
				status: "planned",
			}) as QueueItem;
		const q = sortQueue([
			item("R1", "run", 0),
			item("S-A", "strength", 0),
			item("R2", "run", 2),
			item("M1", "mobility", 2),
		]);
		expect(q.map((x) => x.id)).toEqual(["S-A", "R1", "R2", "M1"]);
		expect(nextUp(q, new Set(), false, 0)?.id).toBe("S-A");
		expect(nextUp(q, new Set(["S-A"]), true, 0)?.id).toBe("R1");
		// On Monday, with Monday's run done, Wednesday's run waits for its day.
		expect(nextUp(q, new Set(["S-A", "R1"]), true, 0)?.id).toBe("M1");
		expect(nextUp(q, new Set(["S-A", "R1"]), true, 2)?.id).toBe("R2");
	});

	test("a low day or a head cold: the easy short run, a walk of the same minutes, or rest", () => {
		const low = { date: "2026-11-30", energy: 1, mood: 1, sleep: 1 };
		const ok = { date: "2026-11-30", energy: 4, mood: 4, sleep: 4 };
		const options: DayOption[] = ["easy_run", "walk_only", "rest"];
		const a = adjustToday("run", { ...low, ill: "none" }, []);
		expect(a.level).toBe("low");
		expect(a.options).toEqual(options);
		const cold = adjustToday("run", { ...ok, ill: "above_neck" }, []);
		expect(cold.level).toBe("ill_light");
		expect(cold.options).toEqual(options);
		expect(
			adjustToday("run", { ...low, ill: "below_neck_or_fever" }, []).options,
		).toEqual(["rest"]);
		// Other sessions keep their own options.
		expect(
			adjustToday("aerobic", { ...ok, ill: "above_neck" }, []).options,
		).toEqual(["rest", "easy_walk"]);
	});
});

describe("the run plan's hold", () => {
	const START = weekOf(20_400);
	const plan: PlanSettings = {
		goal: "5k",
		startDay: START,
		startPhase: "walk_run",
		startStep: 0,
		raceDay: null,
	};
	const state = replay({ plan, runs: [], today: START });
	const held = { code: "health_light", text: "On hold." };

	test("every run not done is blocked with the reason; done runs stay done", () => {
		const free = weekRuns({
			plan,
			state,
			week: START,
			today: START,
			runs: [],
			done: [],
		});
		expect(free.runs.every((r) => r.status === "planned")).toBe(true);
		const w = weekRuns({
			plan,
			state,
			week: START,
			today: START + 2,
			runs: [{ id: "x", day: START, minutes: 20, km: null }],
			done: [{ id: "x", day: START, minutes: 20, km: null }],
			held,
		});
		expect(w.runs[0]?.status).toBe("done");
		const open = w.runs.slice(1);
		expect(open.length).toBeGreaterThan(0);
		expect(open.every((r) => r.status === "blocked")).toBe(true);
		expect(open.every((r) => r.reasons.some((x) => x.code === held.code))).toBe(
			true,
		);
		// The caps still apply to the minutes shown.
		expect(open.every((r) => r.minutes <= 30)).toBe(true);
	});
});
