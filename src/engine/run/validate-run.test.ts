import { describe, expect, test } from "bun:test";
import { validateDraft } from "../validate.ts";
import { dayOf, isoOf, weekOf } from "./days.ts";
import { type PlannedRun, replay, timeline } from "./plan.ts";
import type { LiftDay } from "./schedule.ts";
import { coverage, runnerAdditions } from "./strength.ts";
import type { RunCtx } from "./validate-run.ts";

const W = weekOf(20_400);
const planned = (
	key: string,
	type: PlannedRun["type"],
	day: number,
	minutes = 30,
): PlannedRun => ({
	key,
	index: 0,
	type,
	minutes,
	km: null,
	steps: [],
	hardMinutes: 0,
	status: "planned",
	reasons: [],
	day,
	doneRunId: null,
	cadenceCue: false,
});
const lifts: LiftDay[] = [
	{ day: W, id: "l1", name: "Lower 1", heavyLower: true, done: false },
	{ day: W + 3, id: "l2", name: "Lower 2", heavyLower: true, done: false },
];

const ctx = (over: Partial<RunCtx> = {}): RunCtx => {
	const plan = {
		goal: "10k" as const,
		startDay: W - 7 * 20,
		startPhase: "continuous" as const,
		startStep: 0,
		raceDay: null,
	};
	const state = replay({ plan, runs: [], today: W });
	return {
		goal: "10k",
		raceDay: null,
		week: W,
		today: W,
		runs: [
			planned("e1", "easy", W + 1),
			planned("e2", "easy", W + 4),
			planned("l", "long", W + 6, 50),
		],
		lifts,
		consecutiveOk: false,
		unlocked: { strides: true, quality: false },
		gate: "green",
		history: [{ day: W - 3, minutes: 50, km: 8 }],
		pace: null,
		plannedMinutes: (t) => (t === "long" ? 60 : 40),
		timeline: (goal, raceDay) => timeline({ ...plan, goal, raceDay }, state, W),
		dayOf,
		...over,
	};
};
const base = {
	plan: null,
	exercise: () => undefined,
	lastTopKg: () => null,
	painFlags: [],
};

describe("running drafts are validated against the caps and the pain gate", () => {
	test("moving the long run to the day before a heavy leg day is blocked", () => {
		const v = validateDraft(
			{ kind: "move_run", key: "l", toDate: isoOf(W + 2) },
			{ ...base, run: ctx() },
		);
		expect(v.ok).toBe(false);
		expect(v.violations.map((x) => x.code)).toContain("hard_before_heavy");
	});

	test("moving an easy run to a free day is fine; out of the week is not", () => {
		expect(
			validateDraft(
				{ kind: "move_run", key: "e1", toDate: isoOf(W + 2) },
				{ ...base, run: ctx() },
			).ok,
		).toBe(true);
		const v = validateDraft(
			{ kind: "move_run", key: "e1", toDate: isoOf(W + 9) },
			{ ...base, run: ctx() },
		);
		expect(v.violations.map((x) => x.code)).toContain("other_week");
	});

	test("a run type change may not exceed the single-run cap", () => {
		const v = validateDraft(
			{ kind: "run_type", key: "e1", type: "easy", minutes: 58 },
			{ ...base, run: ctx({ plannedMinutes: () => 70 }) },
		);
		expect(v.violations.map((x) => x.code)).toContain("spike_cap");
		const ok = validateDraft(
			{ kind: "run_type", key: "e1", type: "easy", minutes: 35 },
			{ ...base, run: ctx() },
		);
		expect(ok.ok).toBe(true);
	});

	test("first run with no history: the cap is the first-run allowance", () => {
		const v = validateDraft(
			{ kind: "run_type", key: "e1", type: "easy", minutes: 35 },
			{ ...base, run: ctx({ history: [] }) },
		);
		expect(v.violations.map((x) => x.code)).toContain("spike_cap");
	});

	test("never longer than the plan, and no harder runs after an amber check", () => {
		const over = validateDraft(
			{ kind: "run_type", key: "e1", type: "easy", minutes: 45 },
			{ ...base, run: ctx({ history: [{ day: W - 3, minutes: 90, km: 15 }] }) },
		);
		expect(over.violations.map((x) => x.code)).toContain("over_plan");
		const amber = validateDraft(
			{ kind: "run_type", key: "e1", type: "strides" },
			{ ...base, run: ctx({ gate: "amber" }) },
		);
		expect(amber.violations.map((x) => x.code)).toContain("pain_amber");
	});

	test("locked run types and a red gate block drafts", () => {
		const q = validateDraft(
			{ kind: "run_type", key: "e1", type: "quality" },
			{ ...base, run: ctx() },
		);
		expect(q.violations.map((x) => x.code)).toContain("locked_quality");
		const red = validateDraft(
			{ kind: "move_run", key: "e1", toDate: isoOf(W + 2) },
			{ ...base, run: ctx({ gate: "red" }) },
		);
		expect(red.violations.map((x) => x.code)).toContain("pain_red");
	});

	test("goal: a race before the realistic minimum is blocked; no goal raise on amber", () => {
		const soon = validateDraft(
			{ kind: "run_goal", goal: "marathon", raceDate: isoOf(W + 70) },
			{ ...base, run: ctx() },
		);
		expect(soon.violations.map((x) => x.code)).toContain("race_too_soon");
		const amber = validateDraft(
			{ kind: "run_goal", goal: "half" },
			{ ...base, run: ctx({ gate: "amber" }) },
		);
		expect(amber.violations.map((x) => x.code)).toContain("pain_gate");
		expect(
			validateDraft({ kind: "run_goal", goal: "half" }, { ...base, run: ctx() })
				.ok,
		).toBe(true);
	});

	test("no run plan: running drafts are blocked", () => {
		const v = validateDraft(
			{ kind: "run_goal", goal: "5k" },
			{ ...base, run: null },
		);
		expect(v.violations.map((x) => x.code)).toEqual(["no_run_plan"]);
	});
});

describe("runner strength (02 §3.3)", () => {
	const session = (routineId: string, day: number, ids: string[]) => ({
		routineId,
		week: 5,
		day,
		title: routineId,
		exercises: ids.map((exerciseId) => ({
			exerciseId,
			sets: 3,
			repMin: 8,
			repMax: 10,
			targetRir: 2,
			targetLoadKg: null,
		})),
	});
	const plan = {
		programmeId: "p",
		daysPerWeek: 3,
		currentWeek: 5,
		lastWeek: 6,
		doneThisWeek: [],
		deloadRecommended: false,
		weeks: [
			{
				week: 5,
				phase: "build" as const,
				deload: false,
				sessions: [
					session("A", 1, [
						"Barbell_Squat",
						"Barbell_Bench_Press_-_Medium_Grip",
					]),
					session("B", 2, [
						"Barbell_Deadlift",
						"Standing_Military_Press",
						"Leg_Extensions",
					]),
					session("C", 3, ["Barbell_Squat", "Standing_Calf_Raises"]),
				],
			},
			{
				week: 6,
				phase: "deload" as const,
				deload: true,
				sessions: [session("D", 1, ["Barbell_Squat"])],
			},
		],
	};

	test("fills only the gaps, in build weeks, in lower-body sessions", () => {
		expect(coverage(["Barbell_Squat", "Standing_Calf_Raises"])).toMatchObject({
			quad: true,
			calf_straight: true,
			hip_abduction: false,
			calf_bent: false,
		});
		const adds = runnerAdditions(plan);
		expect(adds.map((a) => a.exerciseId).sort()).toEqual([
			"Seated_Calf_Raise",
			"Thigh_Abductor",
		]);
		expect(adds.every((a) => a.week === 5)).toBe(true);
		expect(new Set(adds.map((a) => a.routineId)).size).toBe(2);
	});

	test("goes through the lifting validator: pain flags block added work", () => {
		const info = (id: string, primary: string[]) => ({
			id,
			name: id,
			primary,
			secondary: [],
			mechanic: "isolation",
			archived: false,
			loadType: "machine" as const,
			category: "strength",
		});
		const infos: Record<string, ReturnType<typeof info>> = {
			Thigh_Abductor: info("Thigh_Abductor", ["abductors"]),
			Seated_Calf_Raise: info("Seated_Calf_Raise", ["calves"]),
		};
		const v0 = validateDraft(
			{ kind: "runner_strength", adds: runnerAdditions(plan) },
			{ ...base, plan, exercise: (id) => infos[id] },
		);
		expect(v0.ok).toBe(true);
		const v1 = validateDraft(
			{ kind: "runner_strength", adds: runnerAdditions(plan) },
			{
				...base,
				plan,
				exercise: (id) => infos[id],
				painFlags: [{ region: "ankle", level: "amber" }],
			},
		);
		expect(v1.violations.map((x) => x.code)).toContain("pain_amber");
	});
});
