// Red flags and draft validation: the coach's hard limits.
import { describe, expect, test } from "bun:test";
import { checkRedFlags } from "./red-flags.ts";
import {
	type DraftPayload,
	type ExerciseChanges,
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
	Leg_Extensions: {
		id: "Leg_Extensions",
		name: "Leg Extensions",
		primary: ["quadriceps"],
		secondary: [],
		mechanic: "isolation",
		archived: false,
		loadType: "machine",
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
	doneThisWeek: [],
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

	test("the current week counts sets already logged: no pushing past 20, honest cuts allowed", () => {
		// Week 5 has one session left (5 bench sets); 14 chest sets are already done.
		const p = plan({ doneThisWeek: [{ exerciseId: "Bench", sets: 14 }] });
		p.weeks[0].sessions = p.weeks[0].sessions.slice(0, 1);
		p.weeks[0].sessions[0].exercises = [item("Bench", 3)];
		for (const w of p.weeks.slice(1))
			for (const s of w.sessions) s.exercises = [item("Bench", 5)];
		// 14 + 3 = 17 now; 14 + 5 = 19 stays under the ceiling.
		expect(
			validateDraft(
				{ kind: "tweak_exercise", exerciseId: "Bench", changes: { sets: 5 } },
				ctx({ plan: p }),
			).ok,
		).toBe(true);
		const heavy = plan({ doneThisWeek: [{ exerciseId: "Bench", sets: 16 }] });
		heavy.weeks[0].sessions = heavy.weeks[0].sessions.slice(0, 1);
		heavy.weeks[0].sessions[0].exercises = [item("Bench", 3)];
		for (const w of heavy.weeks.slice(1))
			for (const s of w.sessions) s.exercises = [item("Bench", 5)];
		// 16 + 5 = 21: over 20 in the current week only.
		const over = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Bench", changes: { sets: 5 } },
			ctx({ plan: heavy }),
		);
		expect(over.violations.map((v) => v.code)).toContain("volume_max");
		expect(over.violations.map((v) => v.message).join(" ")).toContain("21");
		// Cutting the last session from 3 to 2 sets leaves 16 + 2 = 18: fine, not under the floor.
		const cut = plan({ doneThisWeek: [{ exerciseId: "Bench", sets: 16 }] });
		cut.weeks[0].sessions = cut.weeks[0].sessions.slice(0, 1);
		cut.weeks[0].sessions[0].exercises = [item("Bench", 3)];
		cut.weeks = cut.weeks.slice(0, 1);
		expect(
			validateDraft(
				{ kind: "tweak_exercise", exerciseId: "Bench", changes: { sets: 2 } },
				ctx({ plan: cut }),
			).ok,
		).toBe(true);
	});

	test("ramp-in weeks never get more volume than planned", () => {
		const p = plan();
		p.weeks[0].phase = "ramp_in";
		const v = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Curl", changes: { sets: 4 } },
			ctx({ plan: p }),
		);
		expect(v.violations.map((x) => x.code)).toContain("volume_ramp_in");
		expect(
			validateDraft(
				{ kind: "tweak_exercise", exerciseId: "Curl", changes: { sets: 2 } },
				ctx({ plan: p }),
			).ok,
		).toBe(true);
	});

	test("ramp-in weeks never get harder than planned", () => {
		const p = plan();
		p.weeks[0].phase = "ramp_in";
		p.weeks[0].sessions[0].exercises[0].targetRir = 3;
		const squat = (changes: ExerciseChanges, over = p) => {
			const v = validateDraft(
				{ kind: "tweak_exercise", exerciseId: "Barbell_Squat", changes },
				ctx({ plan: over }),
			);
			return v.violations.map((x) => x.code);
		};
		// RIR 2 is what the build plans, but harder than the 3 of the ramp-in session.
		expect(squat({ targetRir: 2 })).toEqual(["increase_ramp_in"]);
		// The last top set was 100 kg.
		expect(squat({ targetLoadKg: 105 })).toEqual(["increase_ramp_in"]);
		expect(squat({ targetLoadKg: 100 })).toEqual([]);
		expect(squat({ targetLoadKg: 40 })).toEqual([]);
		expect(squat({ repMin: 3, repMax: 5 })).toEqual(["increase_ramp_in"]);
		// Easier and lighter-load rep ranges are fine, and all of it once the ramp-in is over.
		expect(squat({ targetRir: 4 })).toEqual([]);
		expect(squat({ repMin: 8, repMax: 12 })).toEqual([]);
		for (const c of [
			{ targetRir: 2 },
			{ targetLoadKg: 105 },
			{ repMin: 3, repMax: 5 },
		])
			expect(squat(c, plan())).toEqual([]);
	});

	test("a fixed load is compared with the planned one before the last top set", () => {
		const p = plan({ deloadRecommended: true });
		for (const w of p.weeks)
			for (const s of w.sessions) s.exercises[0].targetLoadKg = 80;
		const codes = (targetLoadKg: number) =>
			validateDraft(
				{
					kind: "tweak_exercise",
					exerciseId: "Barbell_Squat",
					changes: { targetLoadKg },
				},
				ctx({ plan: p }),
			).violations.map((x) => x.code);
		expect(codes(90)).toEqual(["deload_pending"]);
		expect(codes(75)).toEqual([]);
	});

	test("more reps count as an increase for pain flags and a pending deload", () => {
		const codes = (over: Partial<ValidateCtx>, changes: ExerciseChanges) =>
			validateDraft(
				{ kind: "tweak_exercise", exerciseId: "Barbell_Squat", changes },
				ctx(over),
			).violations.map((x) => x.code);
		const amber = { painFlags: [{ region: "knee", level: "amber" }] as const };
		expect(codes(amber, { repMax: 15 })).toEqual(["pain_amber"]);
		expect(codes(amber, { repMin: 5, repMax: 8 })).toEqual([]);
		expect(
			codes({ plan: plan({ deloadRecommended: true }) }, { repMax: 15 }),
		).toEqual(["deload_pending"]);
	});

	test("reps in reserve have a ceiling", () => {
		const codes = (targetRir: number) =>
			validateDraft(
				{
					kind: "tweak_exercise",
					exerciseId: "Curl",
					changes: { targetRir },
				},
				ctx(),
			).violations.map((x) => x.code);
		expect(codes(5)).toEqual([]);
		expect(codes(6)).toEqual(["rir_ceiling"]);
	});

	test("an empty RIR counts as the engine default: lowering it is an increase", () => {
		const p = plan({ deloadRecommended: true });
		for (const w of p.weeks)
			for (const s of w.sessions)
				s.exercises = s.exercises.map((e) =>
					e.exerciseId === "Curl" ? { ...e, targetRir: null } : e,
				);
		const lower = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Curl", changes: { targetRir: 1 } },
			ctx({ plan: p }),
		);
		expect(lower.violations.map((x) => x.code)).toContain("deload_pending");
		const amber = validateDraft(
			{
				kind: "tweak_exercise",
				exerciseId: "Barbell_Squat",
				changes: { targetRir: 2 },
			},
			ctx({
				plan: (() => {
					const q = plan();
					for (const w of q.weeks)
						for (const s of w.sessions)
							s.exercises = s.exercises.map((e) =>
								e.exerciseId === "Barbell_Squat"
									? { ...e, targetRir: null }
									: e,
							);
					return q;
				})(),
				painFlags: [{ region: "knee", level: "amber" }],
			}),
		);
		// 2 is the default already: not an increase.
		expect(amber.ok).toBe(true);
		const raise = validateDraft(
			{ kind: "tweak_exercise", exerciseId: "Curl", changes: { targetRir: 3 } },
			ctx({ plan: p }),
		);
		expect(raise.ok).toBe(true);
	});

	test("swaps to a more demanding exercise wait for the deload and amber flags", () => {
		const p = plan();
		for (const w of p.weeks)
			for (const s of w.sessions) s.exercises = [item("Leg_Extensions")];
		const harder = {
			kind: "swap_exercise",
			fromExerciseId: "Leg_Extensions",
			toExerciseId: "Barbell_Squat",
		} as const;
		expect(
			validateDraft(
				harder,
				ctx({ plan: { ...p, deloadRecommended: true } }),
			).violations.map((x) => x.code),
		).toContain("deload_pending");
		expect(
			validateDraft(
				harder,
				ctx({ plan: p, painFlags: [{ region: "knee", level: "amber" }] }),
			).violations.map((x) => x.code),
		).toContain("pain_amber");
		expect(
			validateDraft(
				harder,
				ctx({ plan: p, painFlags: [{ region: "back", level: "amber" }] }),
			).violations.map((x) => x.code),
		).toContain("pain_amber");
		// Squat → front squat is not more demanding: allowed in a pending deload, amber warns.
		const level = {
			kind: "swap_exercise",
			fromExerciseId: "Barbell_Squat",
			toExerciseId: "Front_Squat_Clean_Grip",
		} as const;
		expect(
			validateDraft(level, ctx({ plan: plan({ deloadRecommended: true }) })).ok,
		).toBe(true);
		const amber = validateDraft(
			level,
			ctx({ painFlags: [{ region: "knee", level: "amber" }] }),
		);
		expect(amber.ok).toBe(true);
		expect(amber.warnings.join(" ")).toContain("knee");
	});

	test("new routines are blocked while a deload is recommended or a flag covers them", () => {
		const routine: DraftPayload = {
			kind: "new_routine",
			name: "Legs",
			exercises: [item("Leg_Extensions")],
		};
		expect(validateDraft(routine, ctx()).ok).toBe(true);
		expect(
			validateDraft(
				routine,
				ctx({ plan: plan({ deloadRecommended: true }) }),
			).violations.map((x) => x.code),
		).toEqual(["deload_pending"]);
		expect(
			validateDraft(
				routine,
				ctx({ painFlags: [{ region: "knee", level: "amber" }] }),
			).violations.map((x) => x.code),
		).toEqual(["pain_amber"]);
	});
});
