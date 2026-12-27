// Holds and carries: prescribed and logged in seconds, never as kg × reps, and kept out of e1RM,
// records and the strength progression.
import { describe, expect, test } from "bun:test";
import { e1rmOfSet } from "#/engine/e1rm.ts";
import { qualifies } from "#/engine/records.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import {
	holdClock,
	holdResult,
	isOneSided,
	isTimed,
	timedTarget,
} from "#/engine/timed.ts";
import exercises from "../../vendor/free-exercise-db/exercises.json" with {
	type: "json",
};
import type { ExerciseSummary, RoutineDto } from "./api-types.ts";
import { exposureOf } from "./lift-state.ts";
import {
	addExercise,
	type Ctx,
	canQuickRate,
	setModeOf,
	setsOf,
	startSession,
	swapExercise,
	toggleComplete,
} from "./workout.ts";

const ex = (
	id: string,
	loadType: ExerciseSummary["loadType"],
	mechanic: string,
	timed = false,
): ExerciseSummary => ({
	id,
	name: id,
	category: "strength",
	equipment: null,
	loadType,
	mechanic,
	primary: ["abdominals"],
	secondary: [],
	custom: false,
	archived: false,
	timed,
});

const EXERCISES = [
	ex("Cable_Crunch", "cable", "isolation"),
	ex("Plank", "bodyweight", "isolation", true),
	ex("Farmers_Walk", "other", "compound", true),
];

let now = 9_000_000;
const tick = () => {
	now += 1000;
	return now;
};

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
	liftStates: {},
	phase: "ramp_in",
	reactiveDeload: false,
	readiness: null,
	now: tick(),
	tz: "UTC",
	settings: DEFAULT_SETTINGS,
	exercises: new Map(EXERCISES.map((e) => [e.id, e])),
	lastPerformance: {
		Cable_Crunch: {
			sessionId: "old",
			startedAt: 1,
			sets: [
				{ setType: "working", weightKg: 40, reps: 15, rpe: null, rir: null },
			],
		},
	},
	recentE1rms: {},
	baselineE1rm: {},
	loadMultiplier: 1,
	...over,
});

const routine = (exerciseId: string): RoutineDto => ({
	id: "r",
	name: "Lower 1",
	notes: "",
	programmeId: null,
	week: null,
	day: null,
	exercises: [
		{
			id: "re",
			exerciseId,
			position: 0,
			supersetGroup: null,
			sets: 3,
			repMin: 12,
			repMax: 15,
			targetRir: 4,
			targetLoadKg: null,
			restSeconds: 90,
			warmup: false,
			role: "accessory",
			notes: "",
		},
	],
});

const start = (c: Ctx, exerciseId: string) =>
	startSession(c, {
		routine: routine(exerciseId),
		title: "Lower 1",
		programmeId: null,
	}).state;

describe("which exercises are timed", () => {
	const lib = new Map(exercises.map((e) => [e.id, e]));
	const timed = (id: string) => {
		const e = lib.get(id);
		if (!e) throw new Error(id);
		return isTimed(e);
	};

	test("holds and carries are; lifts and stretches are not", () => {
		for (const id of ["Plank", "Side_Bridge", "Farmers_Walk"])
			expect(timed(id)).toBe(true);
		for (const id of ["Cable_Crunch", "Barbell_Squat"])
			expect(timed(id)).toBe(false);
		for (const e of exercises.filter((x) => x.category === "stretching"))
			expect(isTimed(e)).toBe(false);
	});
});

describe("time targets", () => {
	test("a hold starts at 20 s and goes up 5 s past the shortest hold last time", () => {
		expect(
			timedTarget({ exerciseId: "Plank", held: [], phase: null }).seconds,
		).toBe(20);
		expect(
			timedTarget({ exerciseId: "Plank", held: [30, 25, 30], phase: "build" })
				.seconds,
		).toBe(30);
		expect(
			timedTarget({ exerciseId: "Plank", held: [60, 60], phase: "build" })
				.seconds,
		).toBe(60);
	});

	test("the ramp-in keeps holds to 30 s, unless already held longer", () => {
		expect(
			timedTarget({ exerciseId: "Plank", held: [30], phase: "ramp_in" })
				.seconds,
		).toBe(30);
		expect(
			timedTarget({ exerciseId: "Plank", held: [45], phase: "ramp_in" })
				.seconds,
		).toBe(45);
		expect(
			timedTarget({ exerciseId: "Plank", held: [30], phase: "build" }).seconds,
		).toBe(35);
	});

	test("carries start at 30 s", () => {
		expect(
			timedTarget({ exerciseId: "Farmers_Walk", held: [], phase: null })
				.seconds,
		).toBe(30);
	});
});

describe("logging a timed exercise", () => {
	test("a plank swapped in for a crunch is planned and logged in seconds", () => {
		const c = ctx();
		const s0 = start(c, "Cable_Crunch");
		const crunch = s0.entries[0];
		const s = swapExercise(s0, c, crunch.id, "Plank").state;
		const plank = s.entries.find((e) => e.exerciseId === "Plank");
		if (!plank) throw new Error("no plank");
		expect(plank).toMatchObject({
			progression: "timed",
			targetRepMin: null,
			targetRepMax: null,
			targetRir: null,
			replacedExerciseId: "Cable_Crunch",
		});
		const sets = setsOf(s, plank.id);
		expect(
			sets.map((x) => [x.targetSeconds, x.targetWeightKg, x.targetReps]),
		).toEqual(Array(3).fill([20, null, null]));
		expect(setModeOf(sets, c.exercises.get("Plank"), false)).toBe("time");
		expect(canQuickRate(plank, { healthGoal: false, plain: false })).toBe(
			false,
		);
		// Done as shown: 20 s, no load, no reps, so no e1RM.
		const done = toggleComplete(s, sets[0].id, tick()).state;
		const row = setsOf(done, plank.id)[0];
		expect([row.seconds, row.weightKg, row.reps]).toEqual([20, null, null]);
		expect(e1rmOfSet(row)).toBeNull();
	});

	test("planned and added holds get seconds; the next target follows the shortest hold", () => {
		const held = ctx({
			lastPerformance: {
				Plank: {
					sessionId: "old",
					startedAt: 1,
					sets: [25, 20, 25].map((seconds) => ({
						setType: "working" as const,
						weightKg: null,
						reps: null,
						rpe: null,
						rir: null,
						seconds,
					})),
				},
			},
		});
		const s = start(held, "Plank");
		expect(setsOf(s, s.entries[0].id).map((x) => x.targetSeconds)).toEqual([
			25, 25, 25,
		]);
		const added = addExercise(s, held, "Farmers_Walk").state;
		expect(
			setsOf(added, added.entries[1].id).map((x) => x.targetSeconds),
		).toEqual([30, 30, 30]);
	});

	test("timed sets count for no e1RM, record or strength exposure", () => {
		const set = {
			setType: "working" as const,
			weightKg: 80,
			reps: 1,
			rpe: null,
			rir: null,
			seconds: 60,
			completedAt: 1,
			targetReps: null,
			targetWeightKg: null,
		};
		expect(e1rmOfSet(set)).toBeNull();
		expect(qualifies({ ...set, id: "x", sessionId: "s" })).toBe(false);
		expect(qualifies({ ...set, id: "x", sessionId: "s", seconds: null })).toBe(
			true,
		);
		expect(
			exposureOf(
				{
					sessionId: "s",
					progression: "timed",
					targetSets: 3,
					targetRepMin: null,
					targetRepMax: null,
					targetRir: null,
				},
				1,
				[set],
			),
		).toBeNull();
	});
});

describe("timing a set", () => {
	const hold = { startsAt: 100_000 };

	test("counts down to the start, then up in whole seconds", () => {
		expect(holdClock(hold, 95_000)).toEqual({ lead: 5, held: 0 });
		expect(holdClock(hold, 99_100)).toEqual({ lead: 1, held: 0 });
		expect(holdClock(hold, 100_000)).toEqual({ lead: 0, held: 0 });
		expect(holdClock(hold, 135_900)).toEqual({ lead: 0, held: 35 });
	});

	test("the time held is saved, also past the target", () => {
		expect(holdResult({ held: 56, before: null, oneSided: false })).toEqual({
			seconds: 56,
			done: true,
		});
	});

	test("one side at a time: open after the first, the shorter one counts", () => {
		expect(isOneSided("Side_Bridge")).toBe(true);
		expect(isOneSided("Plank")).toBe(false);
		expect(holdResult({ held: 30, before: null, oneSided: true })).toEqual({
			seconds: 30,
			done: false,
		});
		expect(holdResult({ held: 24, before: 30, oneSided: true })).toEqual({
			seconds: 24,
			done: true,
		});
		expect(holdResult({ held: 40, before: 30, oneSided: true }).seconds).toBe(
			30,
		);
	});
});
