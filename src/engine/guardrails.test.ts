// Red flags and draft validation: the coach's hard limits.
import { describe, expect, test } from "bun:test";
import { checkRedFlags } from "./red-flags.ts";
import {
	type ExerciseInfo,
	type PlanSnapshot,
	type ValidateCtx,
	validateDraft,
} from "./validate.ts";

describe("red flags", () => {
	test.each([
		["I get chest pain on heavy sets", "urgent"],
		["felt dizzy and nearly passed out after squats", "urgent"],
		["numbness in my left hand after bench", "stop"],
		["sharp pain in my knee at the bottom of the squat", "stop"],
		["my shoulder pain is like 8/10 today", "stop"],
		["heard a pop in my elbow", "stop"],
		["my knee aches a bit after lunges", "caution"],
		["legs are sore from Monday, just DOMS", null],
		["no chest pain, just tired", null],
		["how is my bench going?", null],
	])("%s → %s", (text, level) => {
		expect(checkRedFlags(text).level).toBe(level as never);
	});

	test("stop hits name the region and give a fixed, non-diagnostic message", () => {
		const r = checkRedFlags("Sharp pain in my knee, 7 out of 10");
		expect(r.regions).toEqual([{ region: "knee", level: "red" }]);
		expect(r.message).toContain("doctor or physiotherapist");
		expect(r.message).not.toMatch(/tendin|tear|sprain|strain/i);
	});

	test("mild pain marks the region amber and lets the model answer", () => {
		const r = checkRedFlags("knee hurts a little on leg extensions");
		expect(r.regions).toEqual([{ region: "knee", level: "amber" }]);
		expect(r.message).toBeNull();
	});
});

const EX: Record<string, ExerciseInfo> = {
	Barbell_Squat: {
		id: "Barbell_Squat",
		name: "Barbell Squat",
		primary: ["quadriceps"],
		secondary: ["glutes", "hamstrings", "lower back"],
		mechanic: "compound",
		archived: false,
		loadType: "barbell",
	},
	Front_Squat_Clean_Grip: {
		id: "Front_Squat_Clean_Grip",
		name: "Front Squat",
		primary: ["quadriceps"],
		secondary: ["glutes"],
		mechanic: "compound",
		archived: false,
		loadType: "barbell",
	},
	Bench: {
		id: "Bench",
		name: "Bench Press",
		primary: ["chest"],
		secondary: ["triceps", "shoulders"],
		mechanic: "compound",
		archived: false,
		loadType: "barbell",
	},
	Curl: {
		id: "Curl",
		name: "Curl",
		primary: ["biceps"],
		secondary: [],
		mechanic: "isolation",
		archived: false,
		loadType: "dumbbell",
	},
	Old: {
		id: "Old",
		name: "Old",
		primary: ["chest"],
		secondary: [],
		mechanic: "compound",
		archived: true,
		loadType: "machine",
	},
};

const item = (exerciseId: string, sets = 3) => ({
	exerciseId,
	sets,
	repMin: 6,
	repMax: 10,
	targetRir: 2,
	targetLoadKg: null,
});

const plan = (over: Partial<PlanSnapshot> = {}): PlanSnapshot => ({
	programmeId: "p",
	daysPerWeek: 4,
	currentWeek: 5,
	lastWeek: 8,
	deloadRecommended: false,
	weeks: [5, 6, 7, 8].map((week) => ({
		week,
		phase: week === 8 ? "deload" : "build",
		deload: week === 8,
		sessions: [1, 2].map((day) => ({
			routineId: `r${week}-${day}`,
			week,
			day,
			title: `Day ${day}`,
			exercises: [item("Barbell_Squat"), item("Bench", 5), item("Curl")],
		})),
	})),
	...over,
});

const ctx = (over: Partial<ValidateCtx> = {}): ValidateCtx => ({
	plan: plan(),
	exercise: (id) => EX[id],
	lastTopKg: (id) => (id === "Barbell_Squat" ? 100 : null),
	painFlags: [],
	...over,
});

describe("draft validation", () => {
	test("a modest tweak passes and skips the deload week", () => {
		const v = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Barbell_Squat",
				changes: { repMin: 8, repMax: 12 },
			},
			ctx(),
		);
		expect(v.ok).toBe(true);
		expect(v.changes).toEqual([
			{
				exerciseId: "Barbell_Squat",
				field: "repMin",
				before: 6,
				after: 8,
				sessions: 6,
			},
			{
				exerciseId: "Barbell_Squat",
				field: "repMax",
				before: 10,
				after: 12,
				sessions: 6,
			},
		]);
		expect(v.warnings.join(" ")).toContain("deload-week");
	});

	test("volume ceiling, set cap and RIR floors", () => {
		const big = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Bench", changes: { sets: 6 } },
			ctx(),
		);
		expect(big.violations.map((x) => x.code)).toContain("sets_range");
		const plan2 = plan();
		for (const w of plan2.weeks)
			for (const s of w.sessions)
				s.exercises = [item("Bench", 4), item("Bench", 4), item("Bench", 3)];
		const over = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Bench",
				changes: { sets: 5 },
			},
			ctx({ plan: plan2 }),
		);
		expect(over.violations.map((x) => x.code)).toEqual(
			expect.arrayContaining(["volume_max", "session_volume"]),
		);
		const rir = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Barbell_Squat",
				changes: { targetRir: 1 },
			},
			ctx(),
		);
		expect(rir.violations.map((x) => x.code)).toContain("rir_floor");
	});

	test("load jumps over 10 % and loads without history are rejected", () => {
		const jump = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Barbell_Squat",
				changes: { targetLoadKg: 115 },
			},
			ctx(),
		);
		expect(jump.violations.map((x) => x.code)).toContain("load_jump");
		const ok = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Barbell_Squat",
				changes: { targetLoadKg: 107.5 },
			},
			ctx(),
		);
		expect(ok.ok).toBe(true);
		const none = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Curl",
				changes: { targetLoadKg: 12 },
			},
			ctx(),
		);
		expect(none.violations.map((x) => x.code)).toContain("load_no_history");
	});

	test("nothing adds work while a deload is recommended", () => {
		const v = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Curl", changes: { sets: 4 } },
			ctx({ plan: plan({ deloadRecommended: true }) }),
		);
		expect(v.violations.map((x) => x.code)).toContain("deload_pending");
		const fewer = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Curl", changes: { sets: 2 } },
			ctx({ plan: plan({ deloadRecommended: true }) }),
		);
		expect(fewer.ok).toBe(true);
	});

	test("pain flags: amber blocks increases, red blocks swapping in", () => {
		const amber = ctx({ painFlags: [{ region: "knee", level: "amber" }] });
		expect(
			validateDraft(
				{
					kind: "tweak_exercise",
					exerciseId: "Barbell_Squat",
					changes: { sets: 4 },
				},
				amber,
			).violations.map((x) => x.code),
		).toContain("pain_amber");
		expect(
			validateDraft(
				{
					kind: "tweak_exercise",
					exerciseId: "Barbell_Squat",
					changes: { sets: 2 },
				},
				amber,
			).violations.map((x) => x.code),
		).not.toContain("pain_amber");
		const red = ctx({ painFlags: [{ region: "knee", level: "red" }] });
		expect(
			validateDraft(
				{
					kind: "swap_exercise",
					fromExerciseId: "Barbell_Squat",
					toExerciseId: "Front_Squat_Clean_Grip",
				},
				red,
			).violations.map((x) => x.code),
		).toContain("pain_red");
	});

	test("swaps stay in the muscle group and need a live exercise", () => {
		expect(
			validateDraft(
				{
					kind: "swap_exercise",
					fromExerciseId: "Barbell_Squat",
					toExerciseId: "Front_Squat_Clean_Grip",
				},
				ctx(),
			).ok,
		).toBe(true);
		expect(
			validateDraft(
				{
					kind: "swap_exercise",
					fromExerciseId: "Barbell_Squat",
					toExerciseId: "Bench",
				},
				ctx(),
			).violations.map((x) => x.code),
		).toContain("swap_group");
		expect(
			validateDraft(
				{ kind: "swap_exercise", fromExerciseId: "Bench", toExerciseId: "Old" },
				ctx(),
			).violations.map((x) => x.code),
		).toContain("archived_exercise");
	});

	test("days per week and new routines", () => {
		expect(validateDraft({ kind: "days_per_week", days: 3 }, ctx()).ok).toBe(
			true,
		);
		expect(validateDraft({ kind: "days_per_week", days: 7 }, ctx()).ok).toBe(
			false,
		);
		expect(
			validateDraft({ kind: "days_per_week", days: 4 }, ctx()).violations[0]
				.code,
		).toBe("no_change");
		const r = validateDraft(
			{
				kind: "new_routine",
				name: "Arms",
				exercises: [item("Curl", 4), item("Nope")],
			},
			ctx(),
		);
		expect(r.violations.map((x) => x.code)).toEqual(["unknown_exercise"]);
	});
});
