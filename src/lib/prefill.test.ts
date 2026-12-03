// Ghost weights in the logger: where each comes from, in priority order, and how later sets
// follow the set above.
import { describe, expect, test } from "bun:test";
import { advanceLiftState, emptyLiftState } from "#/engine/progression.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import type { ExerciseSummary, RoutineDto } from "#/lib/api-types.ts";
import {
	addExercise,
	addSet,
	type Ctx,
	ctxFor,
	ghostOf,
	parseSource,
	plannedSets,
	setsOf,
	startEstimate,
	startPlanned,
	startSession,
	toggleComplete,
	updateSet,
} from "./workout.ts";

const ex = (
	id: string,
	loadType: ExerciseSummary["loadType"],
	primary: string[],
	mechanic = "compound",
	name = id.replaceAll("_", " "),
): ExerciseSummary => ({
	id,
	name,
	category: "strength",
	equipment: null,
	loadType,
	mechanic,
	primary,
	secondary: [],
	custom: id.startsWith("custom-"),
	archived: false,
});

const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const EXERCISES = [
	ex(BENCH, "barbell", ["chest"], "compound", "Bench Press"),
	ex("Incline_Dumbbell_Press", "dumbbell", ["chest"]),
	ex("Side_Lateral_Raise", "dumbbell", ["shoulders"], "isolation"),
	ex("Barbell_Squat", "barbell", ["quadriceps"]),
	ex("Pullups", "bodyweight", ["lats"]),
	ex("custom-press", "barbell", ["chest"], "compound", "Paused bench press"),
];

let now = 1_000_000;
const tick = () => {
	now += 1000;
	return now;
};
// The owner's first session: bench 50×8, lateral raise 14×15, no RIR logged.
const benchState = advanceLiftState(emptyLiftState(), {
	sessionId: "s1",
	at: 1,
	mode: "ramp",
	targetSets: 2,
	repMin: 5,
	repMax: 8,
	targetRir: 4,
	sets: [1, 2].map(() => ({
		setType: "working",
		kg: 50,
		reps: 8,
		rir: null,
		targetReps: 8,
		targetKg: null,
	})),
});
const ctx = (over: Partial<Ctx> = {}): Ctx => ({
	liftStates: { [BENCH]: benchState },
	phase: "ramp_in",
	reactiveDeload: false,
	readiness: null,
	now: tick(),
	tz: "UTC",
	settings: DEFAULT_SETTINGS,
	exercises: new Map(EXERCISES.map((e) => [e.id, e])),
	lastPerformance: {
		[BENCH]: {
			sessionId: "s1",
			startedAt: 1,
			sets: [1, 2].map(() => ({
				setType: "working" as const,
				weightKg: 50,
				reps: 8,
				rpe: null,
				rir: null,
			})),
		},
		Side_Lateral_Raise: {
			sessionId: "s1",
			startedAt: 1,
			sets: [1, 2].map(() => ({
				setType: "working" as const,
				weightKg: 14,
				reps: 15,
				rpe: null,
				rir: null,
			})),
		},
	},
	recentE1rms: {},
	baselineE1rm: {},
	loadMultiplier: 1,
	...over,
});

const row = (
	exerciseId: string,
	sets: number,
	repMin: number,
	repMax: number,
	role: "main" | "accessory" = "accessory",
) => ({
	id: exerciseId,
	exerciseId,
	position: 0,
	supersetGroup: null,
	sets,
	repMin,
	repMax,
	targetRir: 4,
	targetLoadKg: null,
	restSeconds: 120,
	warmup: false,
	role,
	notes: "",
});

const routine: RoutineDto = {
	id: "r",
	name: "Upper 2",
	notes: "",
	programmeId: null,
	week: null,
	day: null,
	exercises: [
		row(BENCH, 2, 5, 8, "main"),
		row("Side_Lateral_Raise", 2, 12, 15),
		row("Incline_Dumbbell_Press", 3, 8, 12),
		row("Barbell_Squat", 2, 5, 8, "main"),
		row("Pullups", 2, 6, 10),
	],
};

const ghosts = (s: ReturnType<typeof startSession>["state"], i: number) =>
	setsOf(s, s.entries[i].id).map((x) => [x.targetWeightKg, x.targetSource]);

describe("prefill priority and labels", () => {
	test("engine, then last time, then an estimate, then the lightest load", () => {
		const { state } = startSession(ctx(), {
			routine,
			title: "Upper 2",
			programmeId: null,
		});
		// Ramp-in: the unrated 50 × 8 hit its target, so it reads at the planned RIR 4:
		// 50 × (1 + 12/30) = 70; 8 reps at RIR 4 → 47.7 → 47.5, held at the 50 just done.
		expect(ghosts(state, 0)).toEqual([
			[50, "engine"],
			[50, "engine"],
		]);
		// 15-rep sets give the engine no e1RM: last time's weight.
		expect(ghosts(state, 1)).toEqual([
			[14, "last"],
			[14, "last"],
		]);
		// Never logged: from bench, from its logged e1RM (estimates for new lifts read logged
		// ratings only): 63.3 × 0.33 × 0.8 = 16.7; 12 reps at RIR 4 → 10.9 → 10.
		expect(ghosts(state, 2)).toEqual(Array(3).fill([10, `estimate:${BENCH}`]));
		expect(state.entries[2].targetReason).toBe(
			"Estimate from Bench Press (e1RM 63.3 kg × 0.26, per dumbbell): 12 reps at RIR 4, kept light. Your first session calibrates it.",
		);
		// Nothing related logged: the empty bar.
		expect(ghosts(state, 3)).toEqual([
			[20, "lightest"],
			[20, "lightest"],
		]);
		// Bodyweight: reps only.
		expect(ghosts(state, 4)).toEqual([
			[null, null],
			[null, null],
		]);
	});

	test("a custom exercise estimates from a listed lift on its equipment", () => {
		const p = plannedSets(ctx(), "custom-press", {
			sets: 2,
			repMin: 8,
			repMax: 12,
			targetRir: 3,
			targetLoadKg: null,
		});
		// 63.3 × 0.8 (unlisted barbell press) × 0.8 = 40.5; 12 reps at RIR 4 → 26.4 → 25.
		expect(p.sets).toEqual(
			Array(2).fill({ weightKg: 25, reps: 12, source: `estimate:${BENCH}` }),
		);
	});

	test("once logged, the estimate is gone and normal progression takes over", () => {
		const logged = advanceLiftState(emptyLiftState(), {
			sessionId: "s2",
			at: 2,
			mode: "ramp",
			targetSets: 3,
			repMin: 8,
			repMax: 12,
			targetRir: 4,
			sets: [10, 10, 10].map((reps) => ({
				setType: "working",
				kg: 12.5,
				reps,
				rir: 2,
				targetReps: 12,
				targetKg: 10,
			})),
		});
		const c = ctx({
			liftStates: { [BENCH]: benchState, Incline_Dumbbell_Press: logged },
		});
		expect(startEstimate(c, "Incline_Dumbbell_Press")).toBeNull();
		const p = plannedSets(c, "Incline_Dumbbell_Press", {
			sets: 3,
			repMin: 8,
			repMax: 12,
			targetRir: 4,
			targetLoadKg: null,
		});
		expect(p.prescription.reason.code).toBe("ramp");
		expect(p.sets.every((s) => s.source === "engine")).toBe(true);
	});

	test("sources read back safely", () => {
		expect(parseSource("engine")).toEqual({ kind: "engine" });
		expect(parseSource("estimate:X_Y")).toEqual({
			kind: "estimate",
			fromId: "X_Y",
		});
		expect(parseSource("estimate:")).toBeNull();
		expect(parseSource("nonsense")).toBeNull();
		expect(parseSource(null)).toBeNull();
	});

	test("an added exercise: last time, or an estimate when never logged", () => {
		const { state } = startSession(ctx(), {
			routine: null,
			title: "Free",
			programmeId: null,
		});
		const a = addExercise(state, ctx(), "Side_Lateral_Raise").state;
		expect(ghosts(a, 0)).toEqual([
			[14, "last"],
			[14, "last"],
		]);
		const b = addExercise(a, ctx(), "Incline_Dumbbell_Press").state;
		expect(setsOf(b, b.entries[1].id)[0]).toMatchObject({
			targetSource: `estimate:${BENCH}`,
			targetReps: 12,
		});
		expect(b.entries[1].targetReason).toStartWith("Estimate from Bench Press");
	});
});

describe("later sets follow the set above (ghostOf)", () => {
	const start = () =>
		startSession(ctx(), { routine, title: "Upper 2", programmeId: null }).state;
	type State = ReturnType<typeof start>;
	// What each set shows: its typed weight, else its ghost, with the label.
	const shown = (s: State, entryId: string) => {
		const entry = s.entries.find((e) => e.id === entryId);
		const sets = setsOf(s, entryId);
		return sets.map((x) => {
			const g = ghostOf(entry, sets, x);
			return [x.weightKg ?? g.targetWeightKg, g.targetSource];
		});
	};
	const stored = (s: State, entryId: string) =>
		setsOf(s, entryId).map((x) => [x.targetWeightKg, x.targetSource]);

	test("later unlogged sets show the typed weight, labelled as from the previous set", () => {
		const s = start();
		const incline = s.entries[2].id;
		const [first] = setsOf(s, incline);
		const step = updateSet(s, first.id, { weightKg: 12.5 }, 5);
		expect(shown(step.state, incline)).toEqual([
			[12.5, `estimate:${BENCH}`],
			[12.5, "previous"],
			[12.5, "previous"],
		]);
		// Display only: the plan's targets stay stored and only the typed set is queued.
		expect(stored(step.state, incline)).toEqual(
			Array(3).fill([10, `estimate:${BENCH}`]),
		);
		expect(step.changes.map((c) => c.row.id)).toEqual([first.id]);
	});

	test("they follow the latest set above that is done or typed", () => {
		let s = start();
		const incline = s.entries[2].id;
		const [first, second] = setsOf(s, incline);
		s = updateSet(s, first.id, { weightKg: 12.5 }, 5).state;
		s = updateSet(s, second.id, { weightKg: 15 }, 6).state;
		expect(shown(s, incline).map((x) => x[0])).toEqual([12.5, 15, 15]);
	});

	test("done sets, typed weights and other exercises stay as they are", () => {
		let s = start();
		const incline = s.entries[2].id;
		const [first, second, third] = setsOf(s, incline);
		s = toggleComplete(s, second.id, 5).state;
		s = updateSet(s, third.id, { weightKg: 15 }, 6).state;
		const step = updateSet(s, first.id, { weightKg: 7.5 }, 7);
		expect(step.changes).toHaveLength(1);
		expect(shown(step.state, incline).map((x) => x[0])).toEqual([7.5, 10, 15]);
		expect(shown(step.state, s.entries[0].id)[0][0]).toBe(50);
	});

	test("typing digit by digit ends on the full number; clearing restores the label", () => {
		let s = start();
		const incline = s.entries[2].id;
		const first = setsOf(s, incline)[0];
		s = updateSet(s, first.id, { weightKg: 1 }, 5).state;
		expect(shown(s, incline)[2]).toEqual([10, `estimate:${BENCH}`]);
		s = updateSet(s, first.id, { weightKg: 12 }, 6).state;
		expect(shown(s, incline)[2]).toEqual([12, "previous"]);
		s = updateSet(s, first.id, { weightKg: null }, 7).state;
		expect(shown(s, incline)).toEqual(Array(3).fill([10, `estimate:${BENCH}`]));
	});

	test("a weight far from the ghost is followed only once the set is done", () => {
		let s = start();
		const incline = s.entries[2].id;
		const first = setsOf(s, incline)[0];
		const later = (x: State) => shown(x, incline).slice(1);
		const untouched = Array(2).fill([10, `estimate:${BENCH}`]);
		// 100 for 10 (a slip) and 4 (under half) are not followed while typing.
		s = updateSet(s, first.id, { weightKg: 100 }, 5).state;
		expect(later(s)).toEqual(untouched);
		s = updateSet(s, first.id, { weightKg: 4 }, 6).state;
		expect(later(s)).toEqual(untouched);
		// Done at 4: that is what was lifted, so the next sets show it.
		s = toggleComplete(s, first.id, 7).state;
		expect(later(s)).toEqual(Array(2).fill([4, "previous"]));
	});

	test("the empty bar placeholder is followed at once", () => {
		const s = start();
		const squat = s.entries[3].id;
		const [first] = setsOf(s, squat);
		expect(first.targetSource).toBe("lightest");
		const typed = updateSet(s, first.id, { weightKg: 60 }, 5).state;
		expect(shown(typed, squat)[1]).toEqual([60, "previous"]);
	});

	test("back-off sets planned at another load keep it", () => {
		const s = start();
		const bench = s.entries[0].id;
		const [top, back] = setsOf(s, bench);
		const backoff = {
			...s,
			sets: s.sets.map((x) =>
				x.id === back.id ? { ...x, targetWeightKg: 40 } : x,
			),
		};
		const step = updateSet(backoff, top.id, { weightKg: 47.5 }, 5);
		expect(shown(step.state, bench)[1][0]).toBe(40);
	});

	test("reps follow only when every working set was planned for the same reps", () => {
		let s = start();
		const incline = s.entries[2].id;
		const sets = setsOf(s, incline);
		const reps = (x: State) =>
			setsOf(x, incline).map(
				(y) =>
					y.reps ?? ghostOf(x.entries[2], setsOf(x, incline), y).targetReps,
			);
		const planned = sets[0].targetReps;
		const same = updateSet(s, sets[0].id, { reps: 9 }, 5).state;
		expect(reps(same)).toEqual([9, 9, 9]);
		// A last set planned for other reps (a rep drop): nobody follows the reps.
		s = {
			...s,
			sets: s.sets.map((x) =>
				x.id === sets[2].id ? { ...x, targetReps: (planned ?? 10) - 2 } : x,
			),
		};
		const mixed = updateSet(s, sets[0].id, { reps: 9 }, 6).state;
		expect(reps(mixed)).toEqual([9, planned, (planned ?? 10) - 2]);
	});

	test("warm-ups and drop sets keep their own ghost and lead nobody", () => {
		let s = start();
		const incline = s.entries[2].id;
		const [first, second, third] = setsOf(s, incline);
		s = {
			...s,
			sets: s.sets.map((x) =>
				x.id === first.id
					? { ...x, setType: "warmup" as const, targetWeightKg: 5 }
					: x.id === third.id
						? { ...x, setType: "drop" as const, targetWeightKg: 7.5 }
						: x,
			),
		};
		// A typed warm-up isn't followed by the first working set.
		s = updateSet(s, first.id, { weightKg: 6 }, 5).state;
		expect(shown(s, incline).map((x) => x[0])).toEqual([6, 10, 7.5]);
		// A typed working set isn't followed by the drop set after it.
		s = updateSet(s, second.id, { weightKg: 12.5 }, 6).state;
		expect(shown(s, incline).map((x) => x[0])).toEqual([6, 12.5, 7.5]);
	});

	test("done with the shown ghost: the lifted weight is logged, the plan's target kept", () => {
		let s = start();
		const incline = s.entries[2].id;
		const [first, second] = setsOf(s, incline);
		s = updateSet(s, first.id, { weightKg: 12.5, reps: 10 }, 5).state;
		s = toggleComplete(s, second.id, 6).state;
		const done = setsOf(s, incline)[1];
		expect([done.weightKg, done.reps]).toEqual([12.5, 10]);
		// Still 10: the engine reads 12.5 as raised by hand on this set too (raisedByHand).
		expect(done.targetWeightKg).toBe(10);
	});

	test("an added set copies the set before it as shown", () => {
		let s = start();
		const incline = s.entries[2].id;
		const fresh = addSet(s, incline, 5).state;
		expect(setsOf(fresh, incline).at(-1)?.targetSource).toBe(
			`estimate:${BENCH}`,
		);
		s = updateSet(s, setsOf(s, incline)[0].id, { weightKg: 12.5 }, 6).state;
		const typed = addSet(s, incline, 7).state;
		expect(setsOf(typed, incline).at(-1)).toMatchObject({
			targetWeightKg: 12.5,
			targetSource: "previous",
		});
	});

	test("Health & energy entries keep their planned loads and get no labels", () => {
		const { state } = startPlanned(ctx(), {
			title: "Strength A",
			planItem: "2026-11-30:S-A",
			plan: {
				format: "full",
				minutes: 20,
				rounds: 1,
				exercises: [
					{
						exerciseId: "Incline_Dumbbell_Press",
						slot: "push@db",
						sets: 3,
						repMin: 8,
						repMax: 12,
						target: 10,
						timed: false,
						band: null,
						uni: false,
						tempo: null,
						loadKg: 4,
						targetRir: 2.5,
						restS: 60,
						supersetGroup: null,
						reason: null,
					},
				],
			},
		});
		expect(state.sets.map((x) => x.targetSource ?? null)).toEqual([
			null,
			null,
			null,
		]);
		const step = updateSet(state, state.sets[0].id, { weightKg: 6 }, 5);
		expect(step.changes).toHaveLength(1);
		expect(shown(step.state, state.entries[0].id)[1]).toEqual([4, null]);
		// An exercise added to her session keeps the plain behaviour: no estimate.
		const added = addExercise(state, ctx(), "Barbell_Squat").state;
		expect(setsOf(added, added.entries[1].id)[0].targetWeightKg).toBeNull();
	});
});

describe("the Health & energy goal", () => {
	test("gets no start estimates, in planned or free sessions", () => {
		const c = ctx({ healthGoal: true });
		expect(startEstimate(c, "Incline_Dumbbell_Press")).toBeNull();
		expect(startEstimate(c, "Barbell_Squat")).toBeNull();
		const p = plannedSets(c, "Incline_Dumbbell_Press", {
			sets: 2,
			repMin: 8,
			repMax: 12,
			targetRir: 3,
			targetLoadKg: null,
		});
		expect(p.sets.map((x) => x.weightKg)).toEqual([null, null]);
		const { state } = startSession(c, {
			routine: null,
			title: "Free",
			programmeId: null,
		});
		const added = addExercise(state, c, "Incline_Dumbbell_Press").state;
		expect(
			setsOf(added, added.entries[0].id).map((x) => x.targetWeightKg),
		).toEqual(Array(3).fill(null));
	});

	test("the context knows the goal from the bootstrap", () => {
		const boot = {
			settings: DEFAULT_SETTINGS,
			exercises: [],
			lastPerformance: {},
			recentE1rms: {},
			programme: null,
		};
		expect(ctxFor({ ...boot, goal: "health" }, null, 0).healthGoal).toBe(true);
		expect(ctxFor({ ...boot, goal: "strength" }, null, 0).healthGoal).toBe(
			false,
		);
	});
});
