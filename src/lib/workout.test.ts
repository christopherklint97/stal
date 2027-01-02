import { describe, expect, test } from "bun:test";
import { emptyBests } from "#/engine/records.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import type {
	ActiveSession,
	Bootstrap,
	ExerciseSummary,
	RoutineDto,
} from "./api-types.ts";
import { extraPlanItem } from "./extra.ts";
import {
	addExercise,
	addSet,
	addWarmups,
	type Ctx,
	canQuickRate,
	discardSession,
	effortUserOf,
	finishSession,
	foldSession,
	letGo,
	neverBegun,
	prsFor,
	rateEntry,
	restAfter,
	setsOf,
	showsEffortScale,
	startPlanned,
	startSession,
	swapExercise,
	toggleComplete,
	unratedDone,
	updateSet,
} from "./workout.ts";

const ex = (
	id: string,
	loadType: ExerciseSummary["loadType"],
	mechanic = "compound",
): ExerciseSummary => ({
	id,
	name: id,
	category: "strength",
	equipment: null,
	loadType,
	mechanic,
	primary: [],
	secondary: [],
	custom: false,
	archived: false,
});

let now = 1_000_000;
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
	// The plan's own warm-ups are switched off here and tested on their own ("auto warm-ups").
	settings: { ...DEFAULT_SETTINGS, warmups: false },
	exercises: new Map(
		[
			ex("Bench", "barbell"),
			ex("DB_Press", "dumbbell"),
			ex("Curl", "dumbbell", "isolation"),
			ex("Pushdown", "cable", "isolation"),
		].map((e) => [e.id, e]),
	),
	lastPerformance: {
		Curl: {
			sessionId: "old",
			startedAt: 1,
			sets: [
				{ setType: "working", weightKg: 12, reps: 12, rpe: null, rir: null },
				{ setType: "working", weightKg: 12, reps: 10, rpe: null, rir: null },
			],
		},
	},
	recentE1rms: {},
	baselineE1rm: { Bench: 100 },
	loadMultiplier: 1,
	...over,
});

const routine: RoutineDto = {
	id: "r1",
	name: "Upper",
	notes: "",
	programmeId: null,
	week: null,
	day: null,
	exercises: [
		{
			id: "a",
			exerciseId: "Bench",
			position: 0,
			supersetGroup: null,
			sets: 3,
			repMin: 6,
			repMax: 8,
			targetRir: 3,
			targetLoadKg: null,
			restSeconds: 180,
			warmup: true,
			role: "main",
			notes: "",
		},
		{
			id: "b",
			exerciseId: "Curl",
			position: 1,
			supersetGroup: "A",
			sets: 2,
			repMin: 10,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
			restSeconds: 90,
			warmup: false,
			role: "accessory",
			notes: "",
		},
		{
			id: "c",
			exerciseId: "Pushdown",
			position: 2,
			supersetGroup: "A",
			sets: 2,
			repMin: 10,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
			restSeconds: 90,
			warmup: false,
			role: "accessory",
			notes: "",
		},
	],
};

describe("workout", () => {
	test("a low-readiness day's target is the sets it asks for", () => {
		const target = (readiness: Ctx["readiness"]) =>
			startSession(ctx({ readiness }), {
				routine,
				title: "Upper",
				programmeId: null,
			}).state.entries[0].targetSets;
		expect(target(null)).toBe(3);
		expect(target("low")).toBe(2);
	});

	test("start: ghost values from the baseline, last time, or the lightest load", () => {
		const { state, changes } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		expect(changes.filter((c) => c.kind === "set")).toHaveLength(7);
		const [bench, curl, push] = state.entries;
		// 100 e1RM, 8 reps at 3 RIR: 100 / 1.3667 = 73.2 → rounded down to 72.5
		expect(
			setsOf(state, bench.id).map((s) => [
				s.targetWeightKg,
				s.targetReps,
				s.targetSource,
			]),
		).toEqual([
			[72.5, 8, "engine"],
			[72.5, 8, "engine"],
			[72.5, 8, "engine"],
		]);
		// no e1RM history: last session's sets
		expect(
			setsOf(state, curl.id).map((s) => [
				s.targetWeightKg,
				s.targetReps,
				s.targetSource,
			]),
		).toEqual([
			[12, 12, "last"],
			[12, 10, "last"],
		]);
		// never logged, nothing in its family logged: the lightest load (no estimate from the
		// bench baseline; estimates never cross families)
		expect(
			setsOf(state, push.id).map((s) => [
				s.targetWeightKg,
				s.targetReps,
				s.targetSource,
			]),
		).toEqual([
			[2.5, 12, "lightest"],
			[2.5, 12, "lightest"],
		]);
		expect(push.targetReason).toStartWith("First time, nothing related logged");
	});

	test("one tap completes with the ghost values; again undoes; typed values win", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const first = setsOf(state, state.entries[0].id)[0];
		let step = toggleComplete(state, first.id, 5);
		expect(step.completed).toBe(true);
		expect(step.state.sets.find((s) => s.id === first.id)).toMatchObject({
			weightKg: 72.5,
			reps: 8,
			completedAt: 5,
		});
		step = toggleComplete(step.state, first.id, 6);
		expect(step.completed).toBe(false);
		state = updateSet(step.state, first.id, { reps: 6, rpe: 8 }, 7).state;
		state = toggleComplete(state, first.id, 8).state;
		expect(state.sets.find((s) => s.id === first.id)).toMatchObject({
			reps: 6,
			rpe: 8,
			completedAt: 8,
		});
		// no reps known at all: can't complete
		const empty = {
			...state,
			sets: state.sets.map((s) =>
				s.id === first.id
					? { ...s, reps: null, targetReps: null, completedAt: null }
					: s,
			),
		};
		expect(toggleComplete(empty, first.id, 9).changes).toEqual([]);
	});

	test("one tap adds a set like the last one", () => {
		const { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const bench = state.entries[0];
		const done = updateSet(
			state,
			setsOf(state, bench.id)[2].id,
			{ weightKg: 75, reps: 7 },
			10,
		).state;
		const { state: next, changes } = addSet(done, bench.id, 11);
		const added = setsOf(next, bench.id)[3];
		expect(added).toMatchObject({
			position: 3,
			targetWeightKg: 75,
			targetReps: 7,
			setType: "working",
			completedAt: null,
		});
		expect(changes).toHaveLength(1);
	});

	test("warm-ups go before the working sets", () => {
		const { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const bench = state.entries[0];
		const next = addWarmups(
			state,
			bench.id,
			[
				{ weightKg: 20, reps: 8 },
				{ weightKg: 40, reps: 5 },
			],
			12,
		).state;
		expect(setsOf(next, bench.id).map((s) => [s.setType, s.position])).toEqual([
			["warmup", 0],
			["warmup", 1],
			["working", 2],
			["working", 3],
			["working", 4],
		]);
	});

	test("superset: no rest until the last exercise of the round", () => {
		const { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const [bench, curl, push] = state.entries;
		expect(restAfter(state, setsOf(state, bench.id)[0].id).seconds).toBe(180);
		expect(restAfter(state, setsOf(state, curl.id)[0].id).seconds).toBe(0);
		expect(restAfter(state, setsOf(state, push.id)[0].id).seconds).toBe(90);
	});

	// The owner's session: a superset done as straight sets (every set of the first exercise, then
	// the second). The first exercise's sets never started a timer.
	test("superset done as straight sets: rest after each set but the first", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const [, curl, push] = state.entries;
		const rest = (id: string) => {
			state = toggleComplete(state, id, tick()).state;
			return restAfter(state, id).seconds;
		};
		const [c1, c2] = setsOf(state, curl.id);
		const [p1, p2] = setsOf(state, push.id);
		// Round by round is assumed until the same exercise comes twice in a row.
		expect(rest(c1.id)).toBe(0);
		expect(rest(c2.id)).toBe(90);
		expect(rest(p1.id)).toBe(90);
		expect(rest(p2.id)).toBe(90);
		// An extra set added with "Add set" rests too: nothing is left of the round to go to.
		state = addSet(state, curl.id, tick()).state;
		expect(rest(setsOf(state, curl.id)[2].id)).toBe(90);
	});

	test("superset round by round: straight on to the next exercise, rest after the round", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const [, curl, push] = state.entries;
		const rest = (id: string) => {
			state = toggleComplete(state, id, tick()).state;
			return restAfter(state, id).seconds;
		};
		const [c1, c2] = setsOf(state, curl.id);
		const [p1, p2] = setsOf(state, push.id);
		expect(rest(c1.id)).toBe(0);
		expect(rest(p1.id)).toBe(90);
		expect(rest(c2.id)).toBe(0);
		expect(rest(p2.id)).toBe(90);
	});

	test("superset started from the second exercise: rest after each set", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const [, curl, push] = state.entries;
		const rest = (id: string) => {
			state = toggleComplete(state, id, tick()).state;
			return restAfter(state, id).seconds;
		};
		expect(rest(setsOf(state, push.id)[0].id)).toBe(90);
		// The pushdown already did this round: nothing to go on to, so rest.
		expect(rest(setsOf(state, curl.id)[0].id)).toBe(90);
	});

	test("swap mid-session: done sets stay, the rest move to the new exercise", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const bench = state.entries[0];
		state = toggleComplete(state, setsOf(state, bench.id)[0].id, 20).state;
		const { state: next, changes } = swapExercise(
			state,
			ctx(),
			bench.id,
			"DB_Press",
		);
		expect(next.entries.map((e) => [e.exerciseId, e.position])).toEqual([
			["Bench", 0],
			["DB_Press", 1],
			["Curl", 2],
			["Pushdown", 3],
		]);
		expect(next.entries[1].replacedExerciseId).toBe("Bench");
		expect(setsOf(next, bench.id)).toHaveLength(1);
		expect(setsOf(next, next.entries[1].id)).toHaveLength(2);
		expect(
			changes.filter((c) => c.kind === "set" && c.row.deletedAt != null),
		).toHaveLength(2);
		// Nothing done yet: the original entry goes away entirely.
		const fresh = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		}).state;
		const swapped = swapExercise(fresh, ctx(), fresh.entries[0].id, "DB_Press");
		expect(swapped.state.entries[0].exerciseId).toBe("DB_Press");
		expect(swapped.changes[0]).toMatchObject({
			kind: "entry",
			row: { exerciseId: "Bench" },
		});
		expect(swapped.changes[0].row.deletedAt).not.toBeNull();
	});

	test("in-session PRs count this session's earlier sets", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const bench = state.entries[0];
		const [s1, s2] = setsOf(state, bench.id);
		const boot = {
			bests: {
				Bench: {
					...emptyBests(),
					count: 4,
					firstSessionId: "old",
					e1rm: 90,
					weight: 70,
					volume: 560,
					reps: { 8: 70 },
				},
			},
		};
		state = toggleComplete(state, s1.id, 30).state; // 72.5 × 8
		expect(
			prsFor(state, boot, s1.id)
				.map((p) => p.kind)
				.sort(),
		).toEqual(["e1rm", "reps", "volume", "weight"]);
		state = toggleComplete(state, s2.id, 31).state; // same again: not a PR any more
		expect(prsFor(state, boot, s2.id)).toEqual([]);
	});

	test("a finished session updates the offline copy: ghosts, e1RMs, bests, programme", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		state = toggleComplete(state, state.sets[0].id, 60).state; // bench 72.5 × 8
		const done = finishSession(state, 70).state;
		const boot = {
			lastPerformance: {},
			recentE1rms: { Bench: [80, 85] },
			bests: {},
			programme: null,
			activeSession: done,
		} as unknown as Parameters<typeof foldSession>[0];
		const next = foldSession(boot, done);
		expect(next.lastPerformance.Bench.sets).toEqual([
			{ setType: "working", weightKg: 72.5, reps: 8, rpe: null, rir: null },
		]);
		expect(next.recentE1rms.Bench).toEqual([80, 85, 91.8]);
		expect(next.bests.Bench.weight).toBe(72.5);
		expect(next.activeSession).toBeNull();
	});

	test("an extra workout ticks off its extra, never the planned session", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Extra: Upper",
			programmeId: null,
			planItem: extraPlanItem("x1"),
		});
		expect(state.session.planItem).toBe("extra:x1");
		state = toggleComplete(state, state.sets[0].id, 60).state;
		const done = finishSession(state, 70).state;
		const boot = {
			lastPerformance: {},
			recentE1rms: {},
			bests: {},
			programme: {
				sessions: [{ id: routine.id, doneSessionId: null, doneOn: null }],
				extras: [{ id: "x1", doneSessionId: null }],
				recent: [],
			},
			activeSession: done,
		} as unknown as Parameters<typeof foldSession>[0];
		const next = foldSession(boot, done);
		expect(next.programme?.sessions[0].doneSessionId).toBeNull();
		expect(next.programme?.extras?.[0].doneSessionId).toBe(done.session.id);
		expect(next.programme?.recent?.at(-1)?.extra).toBe(true);
	});

	test("finish drops sets that were never done", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		state = toggleComplete(state, state.sets[0].id, 40).state;
		const { state: done, changes } = finishSession(state, 50);
		expect(done.session.endedAt).toBe(50);
		expect(done.sets).toHaveLength(1);
		expect(changes.at(-1)?.kind).toBe("session");
		expect(changes.filter((c) => c.kind === "set")).toHaveLength(6);
	});

	test("a planned health session: bands, timed holds and a circuit", () => {
		const base = {
			repMin: 8,
			repMax: 15,
			uni: false,
			tempo: null,
			loadKg: null,
			targetRir: 2.5,
			restS: 30,
			supersetGroup: null,
			reason: null,
		};
		const { state, changes } = startPlanned(ctx(), {
			title: "Strength A",
			planItem: "2026-11-30:S-A",
			plan: {
				format: "circuit",
				minutes: 20,
				rounds: 2,
				exercises: [
					{
						...base,
						exerciseId: "stal-seated-band-row",
						slot: "pull@bands",
						sets: 2,
						target: 10,
						timed: false,
						band: "medium",
					},
					{
						...base,
						exerciseId: "Plank",
						slot: "core@none",
						sets: 2,
						target: 20,
						timed: true,
						band: null,
					},
				],
			},
		});
		expect(state.session.planItem).toBe("2026-11-30:S-A");
		expect(state.entries.map((e) => [e.slot, e.supersetGroup])).toEqual([
			["pull@bands", "c"],
			["core@none", "c"],
		]);
		expect(state.sets[0]).toMatchObject({ band: "medium", targetReps: 10 });
		expect(state.sets[2]).toMatchObject({ reps: null, targetSeconds: 20 });
		expect(changes).toHaveLength(1 + 2 + 4);

		// A hold completes with its seconds; an extra set keeps it timed.
		const hold = state.sets[2].id;
		const done = toggleComplete(state, hold, 60).state;
		expect(done.sets[2]).toMatchObject({ reps: null, seconds: 20 });
		const more = addSet(done, state.entries[1].id, 70).state;
		expect(more.sets.at(-1)).toMatchObject({ reps: null, targetSeconds: 20 });
		const band = addSet(done, state.entries[0].id, 80).state;
		expect(band.sets.at(-1)?.band).toBe("medium");
	});

	test("a planned gym day: warm-up sets first, and a swap within the movement stays in the plan", () => {
		const { state } = startPlanned(ctx(), {
			title: "Gym full body",
			planItem: "2026-11-30:S-B",
			plan: {
				format: "full",
				minutes: 30,
				rounds: 1,
				exercises: [
					{
						exerciseId: "Barbell_Hip_Thrust",
						slot: "glute@gym",
						sets: 2,
						repMin: 8,
						repMax: 12,
						target: 10,
						timed: false,
						uni: false,
						tempo: null,
						band: null,
						loadKg: 30,
						targetRir: 2.5,
						restS: 90,
						supersetGroup: null,
						reason: null,
						warmup: [{ kg: 20, reps: 10 }],
					},
				],
			},
		});
		expect(
			state.sets.map((s) => [s.setType, s.targetWeightKg, s.targetReps]),
		).toEqual([
			["warmup", 20, 10],
			["working", 30, 10],
			["working", 30, 10],
		]);
		const id = state.entries[0].id;
		const same = swapExercise(
			state,
			ctx(),
			id,
			"stal-hip-thrust-machine",
		).state;
		expect(same.entries[0]).toMatchObject({
			exerciseId: "stal-hip-thrust-machine",
			slot: "glute@gym",
			progression: "health",
		});
		const other = swapExercise(state, ctx(), id, "Leg_Press").state;
		expect(other.entries[0].slot ?? null).toBeNull();
	});

	const benchDone = () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const bench = state.entries[0];
		state = addWarmups(
			state,
			bench.id,
			[
				{ weightKg: 20, reps: 10 },
				{ weightKg: 50, reps: 5 },
			],
			tick(),
		).state;
		for (const x of setsOf(state, bench.id))
			state = toggleComplete(state, x.id, tick()).state;
		const sets = setsOf(state, bench.id);
		return {
			state,
			bench,
			warmups: sets.filter((x) => x.setType === "warmup"),
			work: sets.filter((x) => x.setType !== "warmup"),
		};
	};
	const effortOf = (st: ActiveSession, entryId: string) =>
		setsOf(st, entryId).map((x): unknown[] => [x.setType, x.rir, x.rpe]);

	test("quick effort: one tap rates only the unrated working sets, a second tap corrects them", () => {
		let { state, bench, warmups, work } = benchDone();
		expect(warmups.length).toBeGreaterThan(0);
		// The second working set was rated by hand.
		state = updateSet(state, work[1].id, { rir: 0 }, tick()).state;
		expect(unratedDone(state, bench.id).map((x) => x.id)).toEqual([
			work[0].id,
			work[2].id,
		]);
		const tap = rateEntry(state, bench.id, 2.5, tick());
		expect(tap.changes.map((c) => c.row.id)).toEqual([work[0].id, work[2].id]);
		expect(effortOf(tap.state, bench.id)).toEqual([
			...warmups.map(() => ["warmup", null, null]),
			["working", 2.5, null],
			["working", 0, null],
			["working", 2.5, null],
		]);
		// A second tap corrects what the first one set; the hand-rated set and warm-ups stay.
		const fix = rateEntry(tap.state, bench.id, 1, tick(), 2.5);
		expect(effortOf(fix.state, bench.id).slice(warmups.length)).toEqual([
			["working", 1, null],
			["working", 0, null],
			["working", 1, null],
		]);
		// Nothing unrated and no earlier tap: no changes.
		expect(rateEntry(fix.state, bench.id, 4, tick()).changes).toEqual([]);
	});

	test("quick effort: a rating set by hand between two taps is kept", () => {
		let { state, bench, warmups, work } = benchDone();
		state = rateEntry(state, bench.id, 2.5, tick()).state;
		// After "Good": set 2 rated RPE 9.5 by hand, set 3 RIR 3 by hand.
		state = updateSet(state, work[1].id, { rpe: 9.5, rir: null }, tick()).state;
		state = updateSet(state, work[2].id, { rir: 3, rpe: null }, tick()).state;
		const hard = rateEntry(state, bench.id, 1, tick(), 2.5);
		expect(hard.changes.map((c) => c.row.id)).toEqual([work[0].id]);
		expect(effortOf(hard.state, bench.id).slice(warmups.length)).toEqual([
			["working", 1, null],
			["working", null, 9.5],
			["working", 3, null],
		]);
	});

	test("quick effort: sets ticked after the first tap are rated by the next", () => {
		let { state } = startSession(ctx(), {
			routine,
			title: "Upper",
			programmeId: null,
		});
		const curl = state.entries[1];
		const [first, second] = setsOf(state, curl.id);
		state = toggleComplete(state, first.id, tick()).state;
		// Sets not done yet are left alone.
		const good = rateEntry(state, curl.id, 2.5, tick());
		expect(good.changes.map((c) => c.row.id)).toEqual([first.id]);
		state = toggleComplete(good.state, second.id, tick()).state;
		const hard = rateEntry(state, curl.id, 1, tick(), 2.5);
		expect(hard.changes.map((c) => c.row.id)).toEqual([first.id, second.id]);
		expect(setsOf(hard.state, curl.id).map((x) => x.rir)).toEqual([1, 1]);
	});

	test("quick effort: an edit is always stamped after the copy it edits", () => {
		let { state, bench, work } = benchDone();
		// A row last written by a device whose clock is ahead.
		const ahead = now + 3_600_000;
		state = {
			...state,
			sets: state.sets.map((x) =>
				x.id === work[0].id ? { ...x, updatedAt: ahead } : x,
			),
		};
		const tap = rateEntry(state, bench.id, 1, tick());
		expect(tap.changes[0].row.updatedAt).toBe(ahead + 1);
		const edit = updateSet(tap.state, work[0].id, { reps: 7 }, tick());
		expect(edit.changes[0].row.updatedAt).toBe(ahead + 2);
	});

	test("the Health & energy goal never sees the RIR scale or the quick row, added or swapped exercises included", () => {
		const health = ctx({ healthGoal: true });
		let { state } = startSession(health, {
			routine,
			title: "Upper",
			programmeId: null,
		});
		state = addExercise(state, health, "DB_Press").state;
		state = swapExercise(state, health, state.entries[0].id, "Pushdown").state;
		const added = state.entries.find((e) => e.exerciseId === "DB_Press");
		const swapped = state.entries.find((e) => e.exerciseId === "Pushdown");
		// Exercises she adds or swaps in don't get the "health" mode...
		expect(added?.progression).not.toBe("health");
		expect(swapped?.progression).not.toBe("health");
		const her = effortUserOf({
			goal: "health",
			health: { profile: { detailed: false } } as Bootstrap["health"],
		});
		// ...and still show no scale, no "RIR?" hint (plainEffort) and no quick row.
		for (const e of state.entries) {
			expect(showsEffortScale(e, her)).toBe(false);
			expect(canQuickRate(e, her)).toBe(false);
		}
		// Detailed mode on her goal: the scale, still no quick row.
		const detailed = { healthGoal: true, plain: false };
		expect(showsEffortScale(state.entries[0], detailed)).toBe(true);
		expect(canQuickRate(state.entries[0], detailed)).toBe(false);
		// The strength goal: both.
		const strength = effortUserOf({ goal: "strength", health: null });
		expect(showsEffortScale(state.entries[0], strength)).toBe(true);
		expect(canQuickRate(state.entries[0], strength)).toBe(true);
		// A Health & energy entry can't be rated even if asked.
		let planned: ActiveSession = {
			...state,
			entries: state.entries.map((e) => ({
				...e,
				progression: "health" as const,
			})),
		};
		const first = planned.entries[0].id;
		for (const x of setsOf(planned, first))
			planned = toggleComplete(planned, x.id, tick()).state;
		expect(unratedDone(planned, first).length).toBeGreaterThan(0);
		const step = rateEntry(planned, first, 0, tick());
		expect(step.changes).toEqual([]);
		expect(step.state).toBe(planned);
	});
});

describe("a workout opened on an earlier day and never begun", () => {
	const at = new Date(2026, 10, 30, 9).getTime();
	const begin = () =>
		startSession(ctx({ now: at }), {
			routine: null,
			title: "Strength A",
			programmeId: null,
		}).state;
	const next = at + 86_400_000;

	test("counts only from another day, with nothing done or written", () => {
		const s = begin();
		expect(neverBegun(null, null, next)).toBe(false);
		expect(neverBegun(s, null, at + 3_600_000)).toBe(false);
		expect(neverBegun(s, null, next)).toBe(true);
		const noted = { ...s, session: { ...s.session, notes: "Ont i ryggen" } };
		expect(neverBegun(noted, null, next)).toBe(false);
	});

	test("a completed set here or in the server's copy keeps it", () => {
		const s = addExercise(begin(), ctx({ now: at }), "Plank").state;
		const set = s.sets[0];
		if (!set) throw new Error("no set");
		const done = { ...s, sets: [{ ...set, completedAt: at + 1 }] };
		expect(neverBegun(s, s, next)).toBe(true);
		expect(neverBegun(done, s, next)).toBe(false);
		expect(neverBegun(s, done, next)).toBe(false);
		// Another workout on the server says nothing about this one.
		const other = { ...done, session: { ...done.session, id: "other" } };
		expect(neverBegun(s, other, next)).toBe(true);
	});

	test("a value typed but not ticked, a note or a rating on an exercise keeps it", () => {
		const s = addExercise(begin(), ctx({ now: at }), "Plank").state;
		const first = s.sets[0]?.id ?? "";
		for (const typed of [{ reps: 8 }, { weightKg: 5 }, { seconds: 30 }])
			expect(
				neverBegun(updateSet(s, first, typed, at + 1).state, null, next),
			).toBe(false);
		for (const over of [{ notes: "Knät kändes" }, { effort: "good" as const }])
			expect(
				neverBegun(
					{ ...s, entries: s.entries.map((e) => ({ ...e, ...over })) },
					null,
					next,
				),
			).toBe(false);
	});

	test("deleted on the server only when it has the same one open and unbegun", () => {
		const s = addExercise(begin(), ctx({ now: at }), "Plank").state;
		const done = {
			...s,
			sets: s.sets.map((x) => ({ ...x, completedAt: at + 1 })),
		};
		const as = (x: ActiveSession, id: string) => ({
			...x,
			session: { ...x.session, id },
		});
		expect(letGo(null, s, next)).toBe("keep");
		expect(letGo(done, s, next)).toBe("keep");
		expect(letGo(s, s, at + 3_600_000)).toBe("keep");
		expect(letGo(s, s, next)).toBe("discard");
		// Not asked, or finished or deleted there: this device only forgets it.
		expect(letGo(s, undefined, next)).toEqual({ open: null });
		expect(letGo(s, null, next)).toEqual({ open: null });
		expect(letGo(s, as(s, "other"), next)).toEqual({ open: null });
		// Begun on another device: that one goes on.
		expect(letGo(s, done, next)).toEqual({ open: done });
		const other = as(done, "other");
		expect(letGo(s, other, next)).toEqual({ open: other });
	});

	test("only the app's own discard is marked as one", () => {
		const row = (auto?: boolean) => {
			const c = discardSession(begin(), next, auto).changes[0];
			return c?.kind === "session" ? c.row.autoDiscarded : null;
		};
		expect(row()).toBe(false);
		expect(row(true)).toBe(true);
	});
});
