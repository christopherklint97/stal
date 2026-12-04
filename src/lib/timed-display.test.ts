// Holds and carries read and behave as time on every screen: one "is this timed?" helper, one
// seconds formatter, no kg × reps, no RIR/RPE rating (a stored one is ignored), no tonnage.
import { describe, expect, test } from "bun:test";
import { reasonText } from "#/engine/progression.ts";
import {
	formatSeconds,
	heldOf,
	isTimedEntry,
	isTimedSet,
	timedPlanText,
	tonnageOf,
} from "#/engine/timed.ts";
import { en } from "#/i18n/en.ts";
import { currentLocale } from "#/i18n/locale.ts";
import { sv } from "#/i18n/sv.ts";
import { planItemText, weekExerciseSummary } from "#/server/coach/tools.ts";
import { type RequestUser, runAs } from "#/server/context.ts";
import { changedCount, decisionLoads } from "./adapt-text.ts";
import type {
	ActiveSession,
	ExerciseDecision,
	ExerciseSummary,
} from "./api-types.ts";
import { exposureOf } from "./lift-state.ts";
import { prescriptionText, setShort, setView } from "./set-view.ts";
import type { EntryRow, SetRow } from "./sync-ops.ts";
import { effortUiOf, rateEntry, setModeOf, unratedDone } from "./workout.ts";

const ex = (id: string, timed: boolean): ExerciseSummary => ({
	id,
	name: id,
	category: "strength",
	equipment: null,
	loadType: timed ? "bodyweight" : "barbell",
	mechanic: "compound",
	primary: ["abdominals"],
	secondary: [],
	custom: false,
	archived: false,
	timed,
});
const PLANK = ex("Plank", true);
const BENCH = ex("Bench", false);

const entry = (
	id: string,
	exerciseId: string,
	progression: string | null,
): EntryRow => ({
	id,
	sessionId: "s1",
	exerciseId,
	position: 0,
	supersetGroup: null,
	restSeconds: 60,
	notes: "",
	replacedExerciseId: null,
	targetSets: 3,
	targetRepMin: null,
	targetRepMax: null,
	targetRir: null,
	targetLoadKg: null,
	progression,
	updatedAt: 1,
	deletedAt: null,
});

const set = (id: string, e: EntryRow, over: Partial<SetRow> = {}): SetRow => ({
	id,
	sessionId: "s1",
	sessionExerciseId: e.id,
	exerciseId: e.exerciseId,
	position: 0,
	setType: "working",
	weightKg: null,
	reps: null,
	rpe: null,
	rir: null,
	completedAt: 10,
	notes: "",
	targetReps: null,
	targetWeightKg: null,
	targetRir: null,
	updatedAt: 1,
	deletedAt: null,
	...over,
});

const STRENGTH = { healthGoal: false, plain: false };

describe("the shared helper and formatter", () => {
	test("a set is timed by its seconds, its target seconds or its exercise", () => {
		expect(isTimedSet({ seconds: 60 })).toBe(true);
		expect(isTimedSet({ targetSeconds: 30 })).toBe(true);
		expect(isTimedSet({ seconds: null }, PLANK)).toBe(true);
		expect(isTimedSet({ seconds: null, targetSeconds: null }, BENCH)).toBe(
			false,
		);
		expect(isTimedSet({})).toBe(false);
		// An entry: planned as timed, a timed exercise, or any timed set.
		expect(isTimedEntry([], undefined, { progression: "timed" })).toBe(true);
		expect(isTimedEntry([], PLANK)).toBe(true);
		expect(isTimedEntry([{ seconds: 45 }], BENCH)).toBe(true);
		expect(
			isTimedEntry([{ seconds: null }], BENCH, { progression: "lp" }),
		).toBe(false);
	});

	test("seconds read '60 s', and 'm:ss min' from 90 s, the same in both languages", () => {
		// The server's per-request language (src/server/context.ts).
		for (const l of ["en", "sv"] as const)
			runAs({ locale: l } as RequestUser, () => {
				expect(currentLocale()).toBe(l);
				expect(formatSeconds(20)).toBe("20 s");
				expect(formatSeconds(60)).toBe("60 s");
				expect(formatSeconds(89)).toBe("89 s");
				expect(formatSeconds(90)).toBe("1:30 min");
				expect(formatSeconds(125)).toBe("2:05 min");
				expect(timedPlanText(3, 30)).toBe("3 × 30 s");
			});
	});

	test("held seconds leave out warm-ups and empty holds", () => {
		expect(
			heldOf([
				{ seconds: 30, setType: "working" },
				{ seconds: 0, setType: "working" },
				{ seconds: 20, setType: "warmup" },
				{ seconds: null, setType: "working" },
				{ seconds: 35 },
			]),
		).toEqual([30, 35]);
	});
});

describe("totals", () => {
	test("tonnage counts kg × reps of lifts only: timed sets and warm-ups add nothing", () => {
		const sets = [
			{ setType: "working", weightKg: 80, reps: 8 },
			{ setType: "warmup", weightKg: 40, reps: 5 },
			// A weighted carry logged in seconds: still no kg × reps.
			{ setType: "working", weightKg: 24, reps: null, seconds: 40 },
			{ setType: "working", weightKg: 10, reps: 10, exerciseId: "Plank" },
		];
		expect(tonnageOf(sets)).toBe(640 + 100);
		// With the exercise known, the plank set (no seconds stored) is left out too.
		expect(
			tonnageOf(sets, (s) =>
				"exerciseId" in s && s.exerciseId === "Plank" ? PLANK : undefined,
			),
		).toBe(640);
	});
});

describe("history detail view of a set", () => {
	test("the owner's plank: seconds shown, no kg, no RIR even though RIR 1 is stored", () => {
		const plank = {
			weightKg: null,
			reps: null,
			rir: 1,
			rpe: null,
			seconds: 60,
		};
		const view = setView(plank, isTimedSet(plank), en);
		expect(view).toEqual({ value: "60 s", effort: [] });
		expect(view.value).not.toContain("kg");
		expect(setShort(plank, true)).toBe("60 s");
	});

	test("a timed set with nothing held yet reads '–', never '– kg × –'", () => {
		expect(
			setView({ weightKg: null, reps: null, targetSeconds: 30 }, true, en),
		).toEqual({ value: "–", effort: [] });
	});

	test("a lift reads kg × reps with its effort", () => {
		expect(
			setView({ weightKg: 82.5, reps: 8, rir: 2, rpe: null }, false, en),
		).toEqual({ value: "82.5 kg × 8", effort: ["RIR 2"] });
		expect(setShort({ weightKg: 82.5, reps: 8 }, false)).toBe("82.5×8");
	});
});

describe("prescriptions", () => {
	const slot = {
		sets: 3,
		repMin: 8,
		repMax: 12,
		targetRir: 2,
		restSeconds: 60,
	};
	test("a timed slot reads sets × seconds: no reps, no RIR", () => {
		expect(prescriptionText(slot, en, 30)).toBe("3 × 30 s · rest 1:00");
		expect(prescriptionText(slot, sv, 30)).toBe("3 × 30 s · vila 1:00");
		expect(prescriptionText({ ...slot, sets: 2 }, en, 90)).toBe(
			"2 × 1:30 min · rest 1:00",
		);
	});
	test("a lift reads sets × reps with RIR", () => {
		expect(prescriptionText(slot, en)).toBe("3 × 8–12 · RIR 2 · rest 1:00");
	});
});

describe("What changed for next time", () => {
	const plank: ExerciseDecision = {
		exerciseId: "Plank",
		did: { kg: null, reps: null, sets: 3, seconds: 25 },
		next: {
			mode: "timed",
			kg: null,
			reps: null,
			sets: 3,
			seconds: 30,
			reason: { code: "timed", seconds: 30, shortest: 25 },
		},
	};
	test("a timed target change reads '25 s → 30 s'", () => {
		expect(decisionLoads(en, plank)).toEqual({ did: "25 s", next: "30 s" });
		expect(reasonText(plank.next.reason)).toBe(
			"30 s: 5 s more than your shortest last time (25 s)",
		);
		expect(changedCount([plank])).toBe(1);
		const same = {
			...plank,
			next: { ...plank.next, seconds: 25 },
		};
		expect(changedCount([same])).toBe(0);
	});
	test("lifts keep kg × reps", () => {
		const bench: ExerciseDecision = {
			exerciseId: "Bench",
			did: { kg: 80, reps: 8, sets: 3 },
			next: {
				mode: "double",
				kg: 82.5,
				reps: 8,
				sets: 3,
				reason: { code: "dp_hold", dropped: 0 },
			},
		};
		expect(decisionLoads(en, bench)).toEqual({
			did: "80 kg × 8",
			next: "82.5 kg × 8",
		});
	});
});

describe("coach context", () => {
	test("a week's hold is seconds, never kg × reps, RIR or e1RM", () => {
		const out = weekExerciseSummary(
			"Plank",
			[
				{
					weightKg: null,
					reps: null,
					rpe: null,
					rir: 1,
					seconds: 60,
					e1rmKg: null,
				},
				{
					weightKg: null,
					reps: null,
					rpe: null,
					rir: null,
					seconds: 45,
					e1rmKg: null,
				},
			],
			true,
		);
		expect(out).toEqual({
			exercise: "Plank",
			sets: 2,
			timed: true,
			holds: ["60 s", "45 s"],
			longestHold: "60 s",
		});
		const text = JSON.stringify(out);
		expect(text).not.toMatch(/kg|RIR|reps|e1rm/i);
	});
	test("a lift keeps its top set", () => {
		expect(
			weekExerciseSummary(
				"Bench",
				[{ weightKg: 80, reps: 8, rpe: null, rir: 2, e1rmKg: 101 }],
				false,
			),
		).toEqual({
			exercise: "Bench",
			sets: 1,
			topSet: "80 kg × 8 @RIR 2",
			bestE1rmKg: 101,
		});
	});
	test("the programme lists a timed slot as sets × seconds", () => {
		const item = {
			exerciseId: "Plank",
			sets: 3,
			repMin: 8,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
		};
		expect(planItemText("Plank", item, 30)).toBe(
			"Plank [Plank] 3×30 s (timed hold: seconds, no reps or RIR)",
		);
		expect(planItemText("Plank", item, 30)).not.toContain("@RIR");
		expect(planItemText("Bench", { ...item, exerciseId: "Bench" }, null)).toBe(
			"Bench [Bench] 3×8–12 @RIR 2",
		);
	});
});

describe("no rating for timed sets", () => {
	const plankEntry = entry("e-plank", "Plank", null);
	const benchEntry = entry("e-bench", "Bench", "double");
	const plankSets = [
		set("p1", plankEntry, { seconds: 60, rir: 1 }),
		set("p2", plankEntry, { seconds: 55 }),
	];
	const benchSets = [set("b1", benchEntry, { weightKg: 80, reps: 8 })];
	const state: ActiveSession = {
		session: {} as ActiveSession["session"],
		entries: [plankEntry, benchEntry],
		sets: [...plankSets, ...benchSets],
	};

	test("no RPE/RIR scale and no quick rating for a hold, in the logger and history", () => {
		// Even when the entry wasn't planned as timed (older rows), the exercise or a set says so.
		expect(effortUiOf(plankEntry, plankSets, PLANK, STRENGTH)).toEqual({
			scale: false,
			quick: false,
		});
		expect(effortUiOf(plankEntry, plankSets, undefined, STRENGTH)).toEqual({
			scale: false,
			quick: false,
		});
		expect(
			effortUiOf({ progression: "timed" }, [], undefined, STRENGTH),
		).toEqual({ scale: false, quick: false });
		expect(effortUiOf(benchEntry, benchSets, BENCH, STRENGTH)).toEqual({
			scale: true,
			quick: true,
		});
		expect(setModeOf(plankSets, undefined, false)).toBe("time");
	});

	test("the quick rating never writes an RIR onto a timed set", () => {
		expect(unratedDone(state, plankEntry.id)).toEqual([]);
		expect(rateEntry(state, plankEntry.id, 2, 100).changes).toEqual([]);
		const timedEntry = { ...plankEntry, progression: "timed" };
		expect(
			rateEntry(
				{ ...state, entries: [timedEntry, benchEntry] },
				plankEntry.id,
				2,
				100,
			).changes,
		).toEqual([]);
		// Lifts still rate.
		expect(rateEntry(state, benchEntry.id, 2, 100).changes).toHaveLength(1);
	});

	test("the engine ignores a stored RIR on a timed set: no lifting exposure", () => {
		const rated = [
			set("x1", benchEntry, { seconds: 60, rir: 1 }),
			set("x2", benchEntry, { targetSeconds: 30, rir: 0 }),
		];
		expect(exposureOf(benchEntry, 0, rated)).toBeNull();
	});
});
