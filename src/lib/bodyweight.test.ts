// Bodyweight work (hanging leg raises, dips, pull-ups) outside Health & energy: the kg field is
// weight added and empty means bodyweight alone. The logger, the engine's ramp-in, warm-ups,
// records and every screen that shows a set agree on it.
import { describe, expect, test } from "bun:test";
import {
	type Exposure,
	type PrescribeInput,
	prescribe,
} from "#/engine/progression.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import { en } from "#/i18n/en.ts";
import { sv } from "#/i18n/sv.ts";
import { type RequestUser, runAs } from "#/server/context.ts";
import type {
	ActiveSession,
	Bootstrap,
	ExerciseSummary,
	RoutineExerciseDto,
} from "./api-types.ts";
import { lastText, setShort, setView } from "./set-view.ts";
import type { SetRow } from "./sync-ops.ts";
import {
	type Ctx,
	finishSession,
	foldSession,
	plannedSets,
	prsFor,
	setModeOf,
	setsOf,
	startSession,
	toggleComplete,
} from "./workout.ts";

const HLR = "Hanging_Leg_Raise";
const DIPS = "Dips_-_Triceps_Version";

const ex = (
	id: string,
	loadType: ExerciseSummary["loadType"],
	over: Partial<ExerciseSummary> = {},
): ExerciseSummary => ({
	id,
	name: id,
	category: "strength",
	equipment: loadType === "bodyweight" ? "body only" : null,
	loadType,
	mechanic: "isolation",
	primary: ["abdominals"],
	secondary: [],
	custom: false,
	archived: false,
	...over,
});

const EXERCISES = [
	ex(HLR, "bodyweight"),
	ex(DIPS, "bodyweight", { mechanic: "compound", primary: ["triceps"] }),
	ex("Bench", "barbell", { mechanic: "compound", primary: ["chest"] }),
	ex("Plank", "bodyweight", { timed: true }),
];

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 8, 17);

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
	liftStates: {},
	phase: "ramp_in",
	reactiveDeload: false,
	readiness: null,
	now: NOW,
	tz: "UTC",
	settings: DEFAULT_SETTINGS,
	exercises: new Map(EXERCISES.map((e) => [e.id, e])),
	lastPerformance: {},
	recentE1rms: {},
	baselineE1rm: {},
	loadMultiplier: 1,
	...over,
});

// The programme's leg raise slot in a ramp-in week (src/engine/comeback.ts legRaise).
const legRaise: RoutineExerciseDto = {
	id: "re-hlr",
	exerciseId: HLR,
	position: 0,
	supersetGroup: null,
	sets: 1,
	repMin: 8,
	repMax: 15,
	targetRir: 4,
	targetLoadKg: null,
	restSeconds: 60,
	warmup: true,
	role: "accessory",
	notes: "",
};

const input = (over: Partial<PrescribeInput> = {}): PrescribeInput => ({
	plan: {
		sets: 1,
		repMin: 8,
		repMax: 15,
		targetRir: 4,
		targetLoadKg: null,
		role: "accessory",
	},
	loadType: "bodyweight",
	lowerBody: false,
	phase: "ramp_in",
	state: undefined,
	baselineE1rm: null,
	settings: DEFAULT_SETTINGS,
	estimate: { e1rm: null, from: null },
	now: NOW,
	...over,
});

const exposure = (kg: number | null, reps: number[]): Exposure => ({
	sessionId: "s1",
	at: NOW - 3 * DAY,
	mode: "ramp",
	targetSets: reps.length,
	repMin: 8,
	repMax: 15,
	targetRir: 4,
	sets: reps.map((r) => ({
		setType: "working",
		kg,
		reps: r,
		rir: null,
		targetReps: 15,
		targetKg: kg,
	})),
});

const last = (weightKg: number | null, reps: number) => ({
	sessionId: "old",
	startedAt: NOW - 3 * DAY,
	sets: [{ setType: "working" as const, weightKg, reps, rpe: null, rir: null }],
});

const set = (over: Partial<SetRow> = {}): SetRow =>
	({
		id: "x",
		sessionId: "s",
		sessionExerciseId: "e",
		exerciseId: HLR,
		position: 0,
		setType: "working",
		weightKg: null,
		reps: null,
		rpe: null,
		rir: null,
		completedAt: null,
		notes: "",
		targetReps: 15,
		targetWeightKg: null,
		targetRir: 4,
		targetSource: null,
		updatedAt: 0,
		deletedAt: null,
		...over,
	}) as SetRow;

const byId = (id: string) => EXERCISES.find((e) => e.id === id);

describe("set mode", () => {
	test("bodyweight work logs added kg × reps outside Health & energy", () => {
		expect(setModeOf([set()], byId(HLR), false)).toBe("bw");
		expect(setModeOf([set()], byId(DIPS), false)).toBe("bw");
	});

	test("Health & energy keeps reps only for bodyweight work", () => {
		expect(setModeOf([set()], byId(HLR), true)).toBe("reps");
	});

	test("lifts stay kg, holds stay seconds", () => {
		expect(setModeOf([set()], byId("Bench"), false)).toBe("kg");
		expect(setModeOf([set()], byId("Plank"), false)).toBe("time");
	});
});

describe("set view", () => {
	test("bodyweight alone reads BW, weight added reads +kg", () => {
		expect(
			setView({ weightKg: null, reps: 10, rir: 4 }, false, en, true),
		).toEqual({ value: "BW × 10", effort: ["RIR 4"] });
		// 0 kg, as bodyweight sets were stored before, is bodyweight alone too.
		expect(setView({ weightKg: 0, reps: 10 }, false, en, true).value).toBe(
			"BW × 10",
		);
		expect(setView({ weightKg: 10, reps: 8 }, false, en, true).value).toBe(
			"+10 kg × 8",
		);
		expect(setView({ weightKg: null, reps: 10 }, false, sv, true).value).toBe(
			"KV × 10",
		);
	});

	test("compact and last-time text", () => {
		expect(setShort({ weightKg: null, reps: 10 }, false, true, en)).toBe(
			"BW×10",
		);
		expect(setShort({ weightKg: 12.5, reps: 6 }, false, true, en)).toBe(
			"+12.5×6",
		);
		expect(lastText({ weightKg: null, reps: 10 }, false, true, en)).toBe(
			"BW × 10",
		);
		expect(lastText({ weightKg: 0, reps: 10 }, false, true, sv)).toBe(
			"KV × 10",
		);
		expect(lastText({ weightKg: 10, reps: 8 }, false, true, en)).toBe(
			"+10 × 8",
		);
	});

	test("lifts and holds read as before", () => {
		expect(setView({ weightKg: 82.5, reps: 8 }, false, en).value).toBe(
			"82.5 kg × 8",
		);
		expect(setShort({ weightKg: 82.5, reps: 8 }, false)).toBe("82.5×8");
		expect(lastText({ weightKg: null, reps: 10 }, false)).toBe("10");
		expect(
			setView({ weightKg: null, reps: null, seconds: 30 }, true, en),
		).toEqual({ value: "30 s", effort: [] });
	});
});

describe("progression: bodyweight in the ramp-in", () => {
	test("Hanging_Leg_Raise, first time: a reps target at the ramp's RIR, no weight to pick", () => {
		const p = prescribe(input());
		expect(p.mode).toBe("ramp");
		expect(p.sets).toEqual([{ kg: null, reps: 15 }]);
		expect(p.reason).toEqual({ code: "bodyweight", reps: [15], rir: 4 });
		expect(p.text).toBe("Ramp-in: 15 reps at RIR 4, bodyweight");
		expect(p.text).not.toContain("pick a weight");
	});

	test("one rep more than last time, up to the top of the range", () => {
		const p = prescribe(
			input({ state: { stalls: 0, exposures: [exposure(null, [10])] } }),
		);
		expect(p.sets).toEqual([{ kg: null, reps: 11 }]);
		expect(p.text).toBe("Ramp-in: 11 reps at RIR 4, bodyweight");
		// Sets logged as 0 kg before this change are bodyweight alone too.
		const old = prescribe(
			input({ state: { stalls: 0, exposures: [exposure(0, [12])] } }),
		);
		expect(old.text).toBe("Ramp-in: 13 reps at RIR 4, bodyweight");
	});

	test("in Swedish", () => {
		runAs({ locale: "sv" } as RequestUser, () =>
			expect(prescribe(input()).text).toBe(
				"Upptrappning: 15 reps på RIR 4, kroppsvikt",
			),
		);
	});

	test("weight added last time keeps the kg path: the ghost follows the added weight", () => {
		const c = ctx({
			liftStates: {
				[DIPS]: { stalls: 0, exposures: [exposure(10, [8, 8])] },
			},
			lastPerformance: { [DIPS]: last(10, 8) },
		});
		const planned = plannedSets(c, DIPS, { ...legRaise, sets: 2 });
		expect(planned.prescription.reason.code).toBe("ramp");
		expect(planned.sets[0]).toMatchObject({ weightKg: 10, source: "last" });
	});

	test("build weeks keep the bodyweight reps target; deloads don't mention a load", () => {
		const build = prescribe(
			input({ phase: "build", plan: { ...input().plan, role: "main" } }),
		);
		expect(build.text).toBe("Bodyweight: aim for 15");
		expect(build.text).not.toContain("pick a weight");
		const deload = prescribe(input({ phase: "deload" }));
		expect(deload.sets).toEqual([{ kg: null, reps: 15 }]);
		expect(deload.text).toBe(
			"Planned deload: half the sets at bodyweight, RIR 3+",
		);
	});
});

describe("logging a bodyweight set", () => {
	const boot = (): Bootstrap =>
		({
			lastPerformance: {},
			recentE1rms: {},
			bests: {},
			liftStates: {},
			engine: null,
			programme: null,
			health: null,
			activeSession: null,
		}) as unknown as Bootstrap;

	const started = (c: Ctx): ActiveSession =>
		startSession(c, {
			routine: {
				id: "r1",
				name: "Day",
				notes: "",
				programmeId: null,
				week: null,
				day: null,
				exercises: [legRaise],
			},
			title: "Day",
			programmeId: null,
		}).state;

	test("starts with no warm-ups, no ghost weight and the ramp's reps", () => {
		const s = started(ctx());
		const sets = setsOf(s, s.entries[0].id);
		expect(sets).toHaveLength(1);
		expect(sets[0]).toMatchObject({
			setType: "working",
			targetWeightKg: null,
			targetReps: 15,
		});
		expect(s.entries[0].targetReason).toBe(
			"Ramp-in: 15 reps at RIR 4, bodyweight",
		);
	});

	test("last time's 0 kg gives no ghost weight", () => {
		const s = started(
			ctx({
				lastPerformance: { [HLR]: last(0, 10) },
				liftStates: { [HLR]: { stalls: 0, exposures: [exposure(0, [10])] } },
			}),
		);
		const [first] = setsOf(s, s.entries[0].id);
		expect(first.targetWeightKg).toBeNull();
		expect(first.targetReps).toBe(11);
	});

	test("an empty kg completes as bodyweight: weight null, no e1RM, no record", () => {
		const s = started(ctx());
		const id = setsOf(s, s.entries[0].id)[0].id;
		const step = toggleComplete(s, id, NOW + 60_000, true);
		expect(step.completed).toBe(true);
		const done = step.state.sets.find((x) => x.id === id);
		expect(done).toMatchObject({ weightKg: null, reps: 15 });
		expect(prsFor(step.state, boot(), id)).toEqual([]);
		const folded = foldSession(
			boot(),
			finishSession(step.state, NOW + 120_000).state,
		);
		expect(folded.recentE1rms[HLR] ?? []).toEqual([]);
		expect(folded.bests[HLR]?.e1rm ?? null).toBeNull();
		expect(folded.lastPerformance[HLR]?.sets[0]).toMatchObject({
			weightKg: null,
			reps: 15,
		});
	});

	test("lifts still complete with 0 kg when nothing was typed", () => {
		const s = started(ctx());
		const id = setsOf(s, s.entries[0].id)[0].id;
		expect(
			toggleComplete(s, id, NOW, false).state.sets.find((x) => x.id === id)
				?.weightKg,
		).toBe(0);
	});
});
