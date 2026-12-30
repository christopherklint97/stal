// The plan's warm-up sets: added when a workout starts, kept in step with the first working
// weight, and never counted as training.
import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS, HEALTH_GYM_DEFAULTS } from "#/engine/settings.ts";
import { type WarmupInput, warmupPlan } from "#/engine/warmup.ts";
import type {
	ActiveSession,
	Bootstrap,
	ExerciseSummary,
	RoutineDto,
	RoutineExerciseDto,
} from "./api-types.ts";
import {
	addExercise,
	addWarmups,
	type Ctx,
	ctxFor,
	deleteSet,
	editSet,
	finishSession,
	foldSession,
	generalWarmupEntry,
	hasWarmups,
	prescriptionFor,
	restAfter,
	setsOf,
	startSession,
	toggleComplete,
	updateSet,
} from "./workout.ts";

const ex = (
	id: string,
	loadType: ExerciseSummary["loadType"],
	mechanic: string,
	primary: string[],
): ExerciseSummary => ({
	id,
	name: id,
	category: "strength",
	equipment: null,
	loadType,
	mechanic,
	primary,
	secondary: [],
	custom: false,
	archived: false,
});

const EXERCISES = [
	ex("Squat", "barbell", "compound", ["quadriceps"]),
	ex("Bench", "barbell", "compound", ["chest"]),
	ex("DB_Press", "dumbbell", "compound", ["chest"]),
	ex("Pullup", "bodyweight", "compound", ["lats"]),
	ex("Curl", "dumbbell", "isolation", ["biceps"]),
];

let now = 5_000_000;
const tick = () => {
	now += 1000;
	return now;
};

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
	liftStates: {},
	phase: null,
	reactiveDeload: false,
	readiness: null,
	now: tick(),
	tz: "UTC",
	settings: DEFAULT_SETTINGS,
	exercises: new Map(EXERCISES.map((e) => [e.id, e])),
	lastPerformance: {
		DB_Press: {
			sessionId: "old",
			startedAt: 1,
			sets: [
				{ setType: "working", weightKg: 30, reps: 10, rpe: null, rir: null },
			],
		},
		Curl: {
			sessionId: "old",
			startedAt: 1,
			sets: [
				{ setType: "working", weightKg: 12, reps: 12, rpe: null, rir: null },
			],
		},
	},
	recentE1rms: {},
	baselineE1rm: { Squat: 140, Bench: 100 },
	loadMultiplier: 1,
	...over,
});

const slot = (
	exerciseId: string,
	position: number,
	over: Partial<RoutineExerciseDto> = {},
): RoutineExerciseDto => ({
	id: `re-${exerciseId}`,
	exerciseId,
	position,
	supersetGroup: null,
	sets: 3,
	repMin: 6,
	repMax: 8,
	targetRir: 2,
	targetLoadKg: null,
	restSeconds: 180,
	warmup: true,
	role: "main",
	notes: "",
	...over,
});

const routineOf = (...exercises: RoutineExerciseDto[]): RoutineDto => ({
	id: "r1",
	name: "Day",
	notes: "",
	programmeId: null,
	week: null,
	day: null,
	exercises: exercises.map((e, position) => ({ ...e, position })),
});

// What a comeback programme day looks like: main lifts and a secondary flagged, the accessory not.
const day = routineOf(
	slot("Squat", 0),
	slot("Bench", 1),
	slot("DB_Press", 2, { role: "secondary", repMin: 8, repMax: 12 }),
	slot("Pullup", 3, { role: "secondary" }),
	slot("Curl", 4, {
		role: "accessory",
		warmup: false,
		repMin: 10,
		repMax: 12,
	}),
);

const start = (c: Ctx, routine: RoutineDto | null = day) =>
	startSession(c, { routine, title: "Day", programmeId: null }).state;

const entryOf = (s: ActiveSession, exerciseId: string) => {
	const e = s.entries.find((x) => x.exerciseId === exerciseId);
	if (!e) throw new Error(exerciseId);
	return e;
};
const warmupsOf = (s: ActiveSession, exerciseId: string) =>
	setsOf(s, entryOf(s, exerciseId).id).filter((x) => x.setType === "warmup");
const workingOf = (s: ActiveSession, exerciseId: string) =>
	setsOf(s, entryOf(s, exerciseId).id).filter((x) => x.setType !== "warmup");
const ramp = (s: ActiveSession, exerciseId: string) =>
	warmupsOf(s, exerciseId).map((x) => ({
		weightKg: x.targetWeightKg,
		reps: x.targetReps,
	}));

/** The ramp the engine gives for the first working set, with these session facts. */
const expected = (
	s: ActiveSession,
	exerciseId: string,
	facts: Pick<WarmupInput, "firstOfSession" | "firstForMuscle"> & {
		e1rmKg?: number | null;
	},
) => {
	const e = EXERCISES.find((x) => x.id === exerciseId);
	const first = workingOf(s, exerciseId)[0];
	if (!e || first.targetWeightKg == null || first.targetReps == null)
		throw new Error(exerciseId);
	return warmupPlan(
		{
			workingKg: first.weightKg ?? first.targetWeightKg,
			workingReps: first.targetReps,
			loadType: e.loadType,
			mechanic: e.mechanic as "compound" | "isolation",
			lowerBody: e.primary.includes("quadriceps"),
			e1rmKg: facts.e1rmKg ?? null,
			...facts,
		},
		DEFAULT_SETTINGS,
	).sets.map(({ weightKg, reps }) => ({ weightKg, reps }));
};

describe("auto warm-ups", () => {
	test("flagged lifts start with their ramp before the working sets, filled in and not done", () => {
		const s = start(ctx());
		// Squat: the first lift of the day (a longer empty-bar set) and the first for the legs.
		expect(ramp(s, "Squat")).toEqual(
			expected(s, "Squat", { firstOfSession: true, firstForMuscle: true }),
		);
		expect(warmupsOf(s, "Squat")[0]).toMatchObject({
			targetWeightKg: 20,
			targetReps: 8,
		});
		// Bench: not the first lift, but the first for the chest: a full ramp.
		expect(ramp(s, "Bench")).toEqual(
			expected(s, "Bench", { firstOfSession: false, firstForMuscle: true }),
		);
		expect(warmupsOf(s, "Bench")[0]).toMatchObject({
			targetWeightKg: 20,
			targetReps: 5,
		});
		// Dumbbell press after bench: the chest is warm, one set at about 60 %.
		expect(ramp(s, "DB_Press")).toEqual(
			expected(s, "DB_Press", { firstOfSession: false, firstForMuscle: false }),
		);
		expect(ramp(s, "DB_Press")).toHaveLength(1);
		// Pull-ups have no working weight, the curl isn't flagged.
		expect(warmupsOf(s, "Pullup")).toEqual([]);
		expect(warmupsOf(s, "Curl")).toEqual([]);

		for (const id of ["Squat", "Bench", "DB_Press"]) {
			const sets = setsOf(s, entryOf(s, id).id);
			const n = warmupsOf(s, id).length;
			expect(n).toBeGreaterThan(0);
			expect(sets.map((x) => x.position)).toEqual(sets.map((_, i) => i));
			expect(sets.slice(0, n).every((x) => x.setType === "warmup")).toBe(true);
			expect(sets.slice(n).every((x) => x.setType === "working")).toBe(true);
			for (const w of warmupsOf(s, id))
				expect(w).toMatchObject({
					completedAt: null,
					weightKg: null,
					reps: null,
					targetRir: null,
				});
			// The working sets keep the prescription they had without warm-ups.
			expect(workingOf(s, id)).toHaveLength(3);
		}
	});

	test("the first lift that gets warm-ups is the first of the session; the latest e1RM is used", () => {
		const s = start(
			ctx({ recentE1rms: { Bench: [90, 120] } }),
			routineOf(slot("Pullup", 0), slot("Bench", 1)),
		);
		expect(warmupsOf(s, "Pullup")).toEqual([]);
		expect(ramp(s, "Bench")).toEqual(
			expected(s, "Bench", {
				firstOfSession: true,
				firstForMuscle: true,
				e1rmKg: 120,
			}),
		);
		expect(warmupsOf(s, "Bench")[0].targetReps).toBe(8);
	});

	test("the general warm-up line sits on the first lift with warm-ups until something is done", () => {
		let s = start(ctx(), routineOf(slot("Pullup", 0), slot("Bench", 1)));
		expect(generalWarmupEntry(s)).toBe(entryOf(s, "Bench").id);
		s = toggleComplete(s, warmupsOf(s, "Bench")[0].id, tick()).state;
		expect(generalWarmupEntry(s)).toBeNull();
		expect(generalWarmupEntry(start(ctx(), null))).toBeNull();
	});

	test("nothing is added when warm-ups are off, on the Health & energy goal, or without a plan", () => {
		const none = (s: ActiveSession) =>
			expect(s.sets.filter((x) => x.setType === "warmup")).toEqual([]);
		none(start(ctx({ settings: { ...DEFAULT_SETTINGS, warmups: false } })));
		none(start(ctx({ healthGoal: true })));
		none(start(ctx({ healthGoal: true, settings: HEALTH_GYM_DEFAULTS })));
		// Started empty, then an exercise added by hand.
		const c = ctx();
		const empty = start(c, null);
		none(empty);
		none(addExercise(empty, c, "Bench").state);
		// A flagged lift whose ramp is empty (working weight at the bar) gets nothing.
		none(
			start(
				ctx({ baselineE1rm: { Bench: 25 } }),
				routineOf(slot("Bench", 0, { repMin: 5, repMax: 5 })),
			),
		);
	});

	test("warm-ups rest a short while, and a superset still goes round by round", () => {
		let s = start(
			ctx(),
			routineOf(
				slot("Bench", 0, { supersetGroup: "A" }),
				slot("Pullup", 1, { supersetGroup: "A", restSeconds: 120 }),
			),
		);
		for (const w of warmupsOf(s, "Bench")) {
			s = toggleComplete(s, w.id, tick()).state;
			expect(restAfter(s, w.id).seconds).toBe(60);
		}
		const a1 = workingOf(s, "Bench")[0];
		s = toggleComplete(s, a1.id, tick()).state;
		expect(restAfter(s, a1.id).seconds).toBe(0);
		const b1 = workingOf(s, "Pullup")[0];
		s = toggleComplete(s, b1.id, tick()).state;
		expect(restAfter(s, b1.id).seconds).toBe(120);
	});

	test("the warm-up sheet doesn't add the same ramp twice", () => {
		const s = start(ctx());
		const bench = entryOf(s, "Bench");
		const same = ramp(s, "Bench") as { weightKg: number; reps: number }[];
		expect(hasWarmups(s, bench.id, same)).toBe(true);
		expect(hasWarmups(s, bench.id, same.slice(1))).toBe(false);
		expect(hasWarmups(s, entryOf(s, "Pullup").id, [])).toBe(false);
		// Adding anyway replaces the warm-ups not done yet instead of stacking them.
		const again = addWarmups(s, bench.id, same, tick()).state;
		expect(warmupsOf(again, "Bench")).toHaveLength(same.length);
		expect(workingOf(again, "Bench")).toHaveLength(3);
	});

	test("a new first working weight refreshes the warm-ups not started yet", () => {
		const c = ctx();
		let s = start(c);
		const before = warmupsOf(s, "Squat");
		const first = workingOf(s, "Squat")[0];
		const kg = (first.targetWeightKg ?? 0) + 10;
		const step = editSet(s, c, first.id, { weightKg: kg }, tick());
		s = step.state;
		expect(ramp(s, "Squat")).toEqual(
			expected(s, "Squat", { firstOfSession: true, firstForMuscle: true }),
		);
		expect(ramp(s, "Squat").at(-1)?.weightKg).toBeGreaterThan(
			before.at(-1)?.targetWeightKg ?? 0,
		);
		// Updated in place where the count allows it; every changed row is in the write queue.
		const ids = new Set(warmupsOf(s, "Squat").map((x) => x.id));
		expect(before.filter((x) => ids.has(x.id)).length).toBeGreaterThan(0);
		for (const w of warmupsOf(s, "Squat"))
			if (
				!before.some(
					(b) => b.id === w.id && b.targetWeightKg === w.targetWeightKg,
				)
			)
				expect(step.changes.some((ch) => ch.row.id === w.id)).toBe(true);
		const sets = setsOf(s, entryOf(s, "Squat").id);
		expect(sets.map((x) => x.position)).toEqual(sets.map((_, i) => i));
		expect(sets[0].setType).toBe("warmup");
		expect(sets.at(-1)?.setType).toBe("working");
	});

	test("a much lighter weight shortens the ramp and deletes the sets it no longer needs", () => {
		const c = ctx();
		let s = start(c);
		const before = warmupsOf(s, "Squat");
		const first = workingOf(s, "Squat")[0];
		const kg = Math.round((first.targetWeightKg ?? 0) * 0.6);
		const step = editSet(s, c, first.id, { weightKg: kg }, tick());
		s = step.state;
		const after = warmupsOf(s, "Squat");
		expect(after.length).toBeLessThan(before.length);
		expect(ramp(s, "Squat")).toEqual(
			expected(s, "Squat", { firstOfSession: true, firstForMuscle: true }),
		);
		const gone = before.filter((b) => !after.some((a) => a.id === b.id));
		for (const g of gone)
			expect(
				step.changes.find((ch) => ch.row.id === g.id)?.row.deletedAt,
			).not.toBeNull();
		const sets = setsOf(s, entryOf(s, "Squat").id);
		expect(sets.map((x) => x.position)).toEqual(sets.map((_, i) => i));
	});

	test("no refresh once a warm-up is done or typed, for a slip, or for a later working set", () => {
		const c = ctx();
		const s = start(c);
		const [w1] = warmupsOf(s, "Squat");
		const [first, second] = workingOf(s, "Squat");
		const kg = (first.targetWeightKg ?? 0) + 10;
		const unchanged = (st: ActiveSession, from: ActiveSession) =>
			expect(ramp(st, "Squat")).toEqual(ramp(from, "Squat"));

		const done = toggleComplete(s, w1.id, tick()).state;
		unchanged(editSet(done, c, first.id, { weightKg: kg }, tick()).state, done);

		const typed = editSet(s, c, w1.id, { reps: 6 }, tick()).state;
		unchanged(editSet(typed, c, first.id, { weightKg: kg }, tick()).state, s);

		// "1" on the way to "100": far from the ghost, so it's left alone.
		unchanged(editSet(s, c, first.id, { weightKg: 1 }, tick()).state, s);

		unchanged(editSet(s, c, second.id, { weightKg: kg }, tick()).state, s);
		unchanged(editSet(s, c, first.id, { reps: 5 }, tick()).state, s);
	});

	test("warm-ups don't count: e1RM, records and the next prescription are the same without them", () => {
		const finish = (keepWarmups: boolean) => {
			let s = start(ctx(), routineOf(slot("Bench", 0)));
			if (!keepWarmups)
				s = { ...s, sets: s.sets.filter((x) => x.setType !== "warmup") };
			for (const x of setsOf(s, s.entries[0].id))
				s = toggleComplete(s, x.id, tick()).state;
			const done = finishSession(s, tick()).state;
			const boot = {
				lastPerformance: {},
				recentE1rms: {},
				bests: {},
				liftStates: {},
				programme: null,
				activeSession: done,
			} as unknown as Bootstrap;
			return foldSession(boot, done);
		};
		const withW = finish(true);
		const without = finish(false);
		expect(
			withW.lastPerformance.Bench.sets.some((x) => x.setType === "warmup"),
		).toBe(true);
		expect(withW.recentE1rms).toEqual(without.recentE1rms);
		const bests = (b: Bootstrap) => ({
			...b.bests.Bench,
			firstSessionId: null,
		});
		expect(bests(withW)).toEqual(bests(without));
		const next = (b: Bootstrap) =>
			prescriptionFor(
				ctx({
					lastPerformance: b.lastPerformance,
					recentE1rms: b.recentE1rms,
					liftStates: b.liftStates,
				}),
				"Bench",
				day.exercises[1],
			);
		expect(next(withW)).toEqual(next(without));
	});
});

describe("a flagged lift with no working weight at the start", () => {
	// No e1RM and no history: the squat starts at the empty bar, so its ramp is empty.
	const unknown = () => ctx({ baselineE1rm: { Bench: 100 } });
	const squatDay = routineOf(
		slot("Squat", 0, { repMin: 5, repMax: 5 }),
		slot("Curl", 1, { role: "accessory", warmup: false }),
	);
	const first = (s: ActiveSession) => workingOf(s, "Squat")[0];
	const type = (s: ActiveSession, c: Ctx, kg: number | null) =>
		editSet(s, c, first(s).id, { weightKg: kg }, tick());

	test("typing the first working weight adds its ramp, the empty bar ghost being no limit", () => {
		const c = unknown();
		let s = start(c, squatDay);
		expect(first(s)).toMatchObject({
			targetWeightKg: 20,
			targetSource: "lightest",
		});
		expect(warmupsOf(s, "Squat")).toEqual([]);
		expect(entryOf(s, "Squat").warmup).toBe(true);
		// "6" on the way to "60": below the bar, nothing yet.
		s = type(s, c, 6).state;
		expect(warmupsOf(s, "Squat")).toEqual([]);
		const step = type(s, c, 60);
		s = step.state;
		expect(warmupsOf(s, "Squat").length).toBeGreaterThan(0);
		expect(ramp(s, "Squat")).toEqual(
			expected(s, "Squat", { firstOfSession: true, firstForMuscle: true }),
		);
		expect(workingOf(s, "Squat")).toHaveLength(3);
		// The new warm-ups go to the write queue with the typed set.
		expect(
			step.changes.filter((x) => x.kind === "set" && x.row.setType === "warmup")
				.length,
		).toBe(warmupsOf(s, "Squat").length);
		// Raising it further refreshes the same ramp, never a second one.
		s = type(s, c, 80).state;
		expect(ramp(s, "Squat")).toEqual(
			expected(s, "Squat", { firstOfSession: true, firstForMuscle: true }),
		);
	});

	test("warm-ups deleted by hand never come back", () => {
		const c = unknown();
		let s = type(start(c, squatDay), c, 60).state;
		for (const w of warmupsOf(s, "Squat")) s = deleteSet(s, w.id, tick()).state;
		expect(entryOf(s, "Squat").warmup).toBe(false);
		s = type(s, c, 70).state;
		s = type(s, c, 90).state;
		expect(warmupsOf(s, "Squat")).toEqual([]);
		// A warm-up turned into a working set counts as removed by hand too.
		let t = type(start(c, squatDay), c, 60).state;
		const w0 = warmupsOf(t, "Squat")[0];
		t = updateSet(t, w0.id, { setType: "working" }, tick()).state;
		expect(entryOf(t, "Squat").warmup).toBe(false);
		const count = warmupsOf(t, "Squat").length;
		t = type(t, c, 100).state;
		expect(warmupsOf(t, "Squat")).toHaveLength(count);
	});

	test("not once a set is done; not for accessories, the Health & energy goal or with warm-ups off", () => {
		const c = unknown();
		let s = start(c, squatDay);
		s = toggleComplete(s, first(s).id, tick()).state;
		// Done at the bar, then corrected to what was lifted: too late for warm-ups.
		s = type(s, c, 60).state;
		expect(warmupsOf(s, "Squat")).toEqual([]);
		const curl = (x: ActiveSession) => workingOf(x, "Curl")[0];
		const fresh = start(c, squatDay);
		const curled = editSet(
			fresh,
			c,
			curl(fresh).id,
			{ weightKg: 20 },
			tick(),
		).state;
		expect(warmupsOf(curled, "Curl")).toEqual([]);
		for (const other of [
			ctx({
				baselineE1rm: {},
				settings: { ...DEFAULT_SETTINGS, warmups: false },
			}),
			ctx({
				baselineE1rm: {},
				healthGoal: true,
				settings: HEALTH_GYM_DEFAULTS,
			}),
		]) {
			const h = start(other, squatDay);
			expect(warmupsOf(type(h, other, 60).state, "Squat")).toEqual([]);
		}
	});

	test("the warm-up sheet after the automatic ramp adds nothing twice", () => {
		const c = unknown();
		const s = type(start(c, squatDay), c, 60).state;
		const squat = entryOf(s, "Squat");
		const same = ramp(s, "Squat") as { weightKg: number; reps: number }[];
		expect(hasWarmups(s, squat.id, same)).toBe(true);
		const again = addWarmups(s, squat.id, same, tick()).state;
		expect(warmupsOf(again, "Squat")).toHaveLength(same.length);
	});
});

describe("ramp-in rests at the start of a workout", () => {
	// A programme generated before ramp-in rests: its week 1 still holds the normal rests.
	const week1 = {
		...routineOf(
			slot("Squat", 0, { restSeconds: 180 }),
			slot("DB_Press", 1, { role: "secondary", restSeconds: 150 }),
			slot("Curl", 2, { role: "accessory", warmup: false, restSeconds: 90 }),
			slot("Pullup", 3, { role: "accessory", warmup: false, restSeconds: 120 }),
			// Set by hand to 4 minutes: kept.
			slot("Bench", 4, { restSeconds: 240 }),
		),
		id: "w1d1",
		programmeId: "p",
		week: 1,
		day: 1,
	};
	const boot = (phase: "ramp_in" | "build") =>
		({
			settings: DEFAULT_SETTINGS,
			exercises: EXERCISES,
			lastPerformance: {},
			recentE1rms: {},
			programme: {
				id: "p",
				startDate: "2026-12-02",
				baselineE1rm: {},
				sessions: [week1],
				weeks: [{ week: 1, phase, loadMultiplier: 1, reactiveDeload: false }],
			},
		}) as unknown as Bootstrap;
	const rests = (phase: "ramp_in" | "build") => {
		const c = ctxFor(boot(phase), "w1d1", tick());
		expect(c.phase).toBe(phase);
		const s = startSession(c, {
			routine: week1,
			title: "Day",
			programmeId: "p",
		}).state;
		return s.entries.map((e) => [e.exerciseId, e.restSeconds]);
	};

	test("a running programme's ramp-in week gets them without being regenerated", () => {
		expect(rests("ramp_in")).toEqual([
			["Squat", 120],
			["DB_Press", 90],
			["Curl", 60],
			["Pullup", 90],
			["Bench", 240],
		]);
	});

	test("build weeks get the normal rests; one set by hand stays", () => {
		expect(rests("build")).toEqual([
			["Squat", 180],
			["DB_Press", 150],
			["Curl", 90],
			["Pullup", 150],
			["Bench", 240],
		]);
	});
});
