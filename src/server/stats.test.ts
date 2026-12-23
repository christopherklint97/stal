// The statistics against the rules everywhere else in the app: what counts as a workout, a set
// and a kg, on which local day and week, against History, the weekly review and the records.
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { activities, runs, sessions, setLogs } from "#/db/schema/index.ts";
import { defaultHealthProfile } from "#/engine/health/profile.ts";
import { dayOf, isoOf } from "#/engine/run/days.ts";
import { liftTrend } from "#/engine/stats.ts";
import type { HealthStats, StrengthStats } from "#/lib/api-types.ts";
import { measured } from "#/lib/exercise-measures.ts";
import { ctxFor, prescriptionFor } from "#/lib/workout.ts";
import { asUser, createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import {
	addWorkouts,
	type TestSet,
	type TestWorkout,
} from "#/test/workouts.ts";
import { handleApi } from "./api.ts";
import { bootstrap } from "./bootstrap.ts";
import { weekFacts } from "./coach/review.ts";
import type { RequestUser } from "./context.ts";
import { weeklyVolume } from "./engine.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { exerciseDetail, exerciseSessionsBefore } from "./exercises.ts";
import { saveGoal } from "./health.ts";
import { listHistory, sessionDetail } from "./history.ts";
import {
	activeProgramme,
	archiveProgramme,
	calendarWeek,
	changeDaysPerWeek,
	createProgramme,
	liftWeekdaysFor,
	moveLiftingDay,
} from "./programme.ts";
import { saveUiPrefs } from "./settings.ts";
import { stats } from "./stats.ts";

beforeAll(() => ensureExercises(db));
afterEach(() => setSystemTime());

const DAY = 86_400_000;
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const SQUAT = "Barbell_Squat";
const ROW = "Bent_Over_Barbell_Row";
const PLANK = "Plank";
const PULLUP = "Pullups";

/** Local noon in Stockholm (summer or winter, both land on the same day). */
const noon = (iso: string) => Date.parse(`${iso}T11:00:00Z`);
const reps = (kg: number, n: number, count = 3, more: Partial<TestSet> = {}) =>
	Array.from({ length: count }, () => ({ kg, reps: n, rir: 2, ...more }));

const strength = (
	u: RequestUser,
	now: number,
	period: "4w" | "3m" | "1y" | "all" = "all",
) => {
	setSystemTime(new Date(now));
	return asUser(u, () => stats(period, now)) as StrengthStats;
};
const add = (u: RequestUser, list: TestWorkout[]) =>
	asUser(u, () => addWorkouts(list));

describe("what counts", () => {
	test("no warm-ups, unfinished or deleted sets, exercises or workouts", () => {
		const u = createTestUser();
		add(u, [
			{
				at: noon("2026-12-07"),
				minutes: 40,
				exercises: [
					{
						id: BENCH,
						sets: [
							{ kg: 40, reps: 10, type: "warmup" },
							{ kg: 80, reps: 5, rir: 2 },
							{ kg: 80, reps: 5, rir: 2 },
							{ kg: 200, reps: 5, done: false },
							{ kg: 200, reps: 5, deleted: true },
						],
					},
					{ id: SQUAT, sets: reps(200, 5), deleted: true },
				],
			},
			{
				at: noon("2026-12-08"),
				deleted: true,
				exercises: [{ id: BENCH, sets: reps(200, 5) }],
			},
			{
				at: noon("2026-12-09"),
				finished: false,
				exercises: [{ id: BENCH, sets: reps(200, 5) }],
			},
		]);
		const s = strength(u, noon("2026-12-10"));
		expect(s.summary.now).toEqual({
			workouts: 1,
			sets: 2,
			kg: 800,
			minutes: 40,
			records: 0,
		});
		expect(s.days).toHaveLength(1);
		expect(s.lifts.map((l) => l.exerciseId)).toEqual([BENCH]);
		// The exercise page leaves the same things out.
		const d = asUser(u, () => exerciseDetail(BENCH));
		expect(d.points).toMatchObject([
			{
				sets: 2,
				topKg: 80,
				topReps: 5,
				volumeKg: 800,
				reps: [{ kg: 80, reps: 5 }],
			},
		]);
		expect(d.sessions).toHaveLength(1);
		expect(d.records).toEqual([]);
		expect(d.repBests).toMatchObject([{ reps: 5, weightKg: 80 }]);
	});

	test("holds add sets but no kg; bodyweight adds only its added weight", () => {
		const u = createTestUser();
		add(u, [
			{
				at: noon("2026-12-07"),
				exercises: [
					{ id: PLANK, sets: [{ seconds: 45, kg: 10 }, { seconds: 60 }] },
					{ id: PULLUP, sets: [{ reps: 8 }, { kg: 10, reps: 5 }] },
				],
			},
		]);
		const s = strength(u, noon("2026-12-08"));
		expect(s.summary.now).toMatchObject({ sets: 4, kg: 50 });
		// Neither has an estimated 1RM worth drawing.
		expect(s.lifts).toEqual([]);
		const [hold, pull] = asUser(u, () => [
			exerciseDetail(PLANK).points?.[0],
			exerciseDetail(PULLUP).points?.[0],
		]);
		expect(hold).toMatchObject({ seconds: 60, volumeKg: 0, topKg: null });
		expect(pull).toMatchObject({
			topKg: 10,
			topReps: 5,
			reps: [
				{ kg: 0, reps: 8 },
				{ kg: 10, reps: 5 },
			],
			volumeKg: 50,
		});
	});

	test("totals, weeks, days, History and the exercise pages agree", () => {
		const u = createTestUser();
		add(
			u,
			[
				"2026-11-23",
				"2026-11-25",
				"2026-11-30",
				"2026-12-02",
				"2026-12-07",
				"2026-12-09",
				"2026-12-14",
			].map((d, i) => ({
				at: noon(d),
				minutes: 30 + i,
				exercises: [
					{ id: BENCH, sets: reps(80 + i * 2.5, 5) },
					{ id: ROW, sets: reps(60 + i, 8 + (i % 3)) },
					{ id: PLANK, sets: [{ seconds: 30 + i }] },
				],
			})),
		);
		const s = strength(u, noon("2026-12-16"));
		const history = asUser(u, () => listHistory(null, 100));
		const sum = <T>(list: T[], f: (x: T) => number) =>
			list.reduce((n, x) => n + f(x), 0);
		const t = s.summary.now;
		expect(t.workouts).toBe(history.length);
		expect(t.sets).toBe(sum(history, (h) => h.sets));
		expect(t.kg).toBeCloseTo(
			sum(history, (h) => h.volumeKg),
			5,
		);
		expect(t.records).toBe(sum(history, (h) => h.prs));
		expect(t.records).toBeGreaterThan(0);
		// A set that beats four things at once is one record, in the tile and in the list.
		expect(s.records).toHaveLength(t.records);
		expect(sum(s.records, (r) => r.kinds.length)).toBeGreaterThan(t.records);
		for (const k of ["workouts", "sets", "kg", "minutes"] as const)
			expect(sum(s.weeks, (w) => w[k])).toBeCloseTo(t[k], 5);
		expect(sum(s.days, (d) => d.sets)).toBe(t.sets);
		expect(sum(s.days, (d) => d.minutes)).toBe(t.minutes);
		// A muscle's exercises add up to its weeks.
		for (const m of s.muscles)
			expect(sum(m.exercises, (e) => e.sets)).toBeCloseTo(
				sum(s.weeks, (w) => w.groups[m.group] ?? 0),
				5,
			);
		// The lift's line and change are the exercise page's, in every period.
		const points = asUser(u, () => exerciseDetail(BENCH)).points ?? [];
		for (const period of ["4w", "3m", "1y", "all"] as const) {
			const { from, lifts } = strength(u, noon("2026-12-16"), period);
			const lift = lifts.find((l) => l.exerciseId === BENCH);
			expect({ levels: lift?.levels, change: lift?.change }).toEqual(
				liftTrend(measured(points, "e1rm"), dayOf(from)),
			);
		}
		// Records newest first, each with its headline kind first.
		expect(s.records[0].at).toBeGreaterThanOrEqual(s.records[1].at);
		const heavier = s.records.find((r) => r.exerciseId === BENCH);
		expect(heavier?.kinds.map((k) => k.kind)).toEqual([
			"e1rm",
			"weight",
			"reps",
			"volume",
		]);
	});

	test("a workout left open ends half an hour after its last set, everywhere", () => {
		const u = createTestUser();
		add(u, [
			{
				at: noon("2026-12-07"),
				// Finished 50 hours late.
				minutes: 50 * 60,
				setMinutes: 40,
				exercises: [{ id: BENCH, sets: reps(80, 5) }],
			},
			{
				at: noon("2026-12-09"),
				minutes: 45,
				exercises: [{ id: BENCH, sets: reps(80, 5) }],
			},
		]);
		const s = strength(u, noon("2026-12-10"));
		expect(s.summary.now.minutes).toBe(70 + 45);
		expect(s.days.map((d) => d.minutes)).toEqual([70, 45]);
		expect(s.weeks[0].minutes).toBe(115);
		expect(
			asUser(u, () => listHistory(null)).map(
				(h) => (h.durationMs ?? 0) / 60_000,
			),
		).toEqual([45, 70]);
		// What is stored stays as it was.
		const stored = asUser(u, () => listHistory(null))[1];
		expect(stored.endedAt).toBe(noon("2026-12-07") + 50 * 3_600_000);
	});

	test("starting to rate effort is not getting stronger", () => {
		const u = createTestUser();
		const week = (i: number) => noon("2026-10-05") + i * 7 * DAY;
		add(
			u,
			Array.from({ length: 10 }, (_, i) => ({
				at: week(i),
				exercises: [
					{ id: BENCH, sets: reps(80, 5, 3, { rir: i < 5 ? null : 3 }) },
				],
			})),
		);
		const s = strength(u, noon("2026-12-08"));
		const { levels, change } = s.lifts[0];
		// The same set reads higher once it is rated …
		expect(levels[9].value).toBeGreaterThan(levels[0].value + 5);
		// … so only the rated stretch is held against itself.
		expect(change.status === "ok" ? change.by : 0).toBe(0);
		expect(s.insights.map((i) => i.kind)).not.toContain("lift_up");
	});

	test("the exercise page gets its best three records, not all of them", () => {
		const u = createTestUser();
		add(
			u,
			Array.from({ length: 12 }, (_, i) => ({
				at: noon("2026-09-07") + i * 7 * DAY,
				exercises: [{ id: BENCH, sets: reps(60 + i * 2.5, 5) }],
			})),
		);
		const d = asUser(u, () => exerciseDetail(BENCH));
		expect(d.records.map((r) => [r.kind, r.weightKg])).toEqual([
			["e1rm", 87.5],
			["weight", 87.5],
			["volume", 87.5],
		]);
	});

	test("an edited or deleted workout changes the numbers", () => {
		const u = createTestUser();
		const [id] = add(u, [
			{ at: noon("2026-12-07"), exercises: [{ id: BENCH, sets: reps(80, 5) }] },
		]);
		expect(strength(u, noon("2026-12-08")).summary.now.kg).toBe(1200);
		db.update(setLogs)
			.set({ weightKg: 100 })
			.where(eq(setLogs.sessionId, id))
			.run();
		expect(strength(u, noon("2026-12-08")).summary.now.kg).toBe(1500);
		db.update(sessions).set({ deletedAt: 1 }).where(eq(sessions.id, id)).run();
		const s = strength(u, noon("2026-12-08"));
		expect(s.firstDay).toBeNull();
		expect(s.summary.now.workouts).toBe(0);
		expect(s.weeks).toEqual([]);
	});
});

describe("local days and weeks", () => {
	const day = (u: RequestUser, now: number) =>
		strength(u, now).days.map((d) => d.date);

	test("a late Sunday workout stays in its week, a clock change or not", () => {
		const u = createTestUser();
		add(u, [
			// 23:30 on Sunday 29 March, the night summer time began (UTC+2).
			{ at: Date.parse("2026-03-29T21:30:00Z") },
			// 00:30 on Monday 26 October, the day after it ended (UTC+1).
			{ at: Date.parse("2026-10-25T23:30:00Z") },
			// 23:30 on Sunday 25 October.
			{ at: Date.parse("2026-10-25T22:30:00Z") },
		]);
		const s = strength(u, noon("2026-10-28"));
		expect(s.days.map((d) => d.date)).toEqual([
			"2026-03-29",
			"2026-10-25",
			"2026-10-26",
		]);
		const weeks = new Map(s.weeks.map((w) => [w.start, w.workouts]));
		expect(weeks.get("2026-03-23")).toBe(1);
		expect(weeks.get("2026-10-19")).toBe(1);
		expect(weeks.get("2026-10-26")).toBe(1);
		// No week is missing or doubled over the two changes.
		expect(s.weeks).toHaveLength(
			(dayOf("2026-10-26") - dayOf("2026-03-23")) / 7 + 1,
		);
	});

	test("New Year's week is one week, and midnight is the local one", () => {
		const u = createTestUser();
		add(u, [
			{ at: noon("2026-12-28") },
			// 00:10 on 1 January in Stockholm, still 31 December in UTC.
			{ at: Date.parse("2026-12-31T23:10:00Z") },
			{ at: noon("2027-01-03") },
			{ at: noon("2027-01-04") },
		]);
		expect(day(u, noon("2027-01-05"))).toEqual([
			"2026-12-28",
			"2027-01-01",
			"2027-01-03",
			"2027-01-04",
		]);
		const s = strength(u, noon("2027-01-05"), "4w");
		expect(s.weeks.map((w) => [w.start, w.workouts])).toEqual([
			["2026-12-28", 3],
			["2027-01-04", 1],
		]);
		expect(s.streakWeeks).toBe(2);
	});

	test("a workout abroad counts on the day it was there", () => {
		const u = createTestUser();
		add(u, [
			// 20:00 on the 7th in New York, 02:00 on the 8th in Stockholm.
			{ at: Date.parse("2026-12-08T01:00:00Z"), tz: "America/New_York" },
			{ at: noon("2026-12-09") },
		]);
		expect(day(u, noon("2026-12-10"))).toEqual(["2026-12-07", "2026-12-09"]);
	});
});

describe("compared with the period before", () => {
	/** Two workouts a week (Monday, Thursday) from `from`, for `weeks` weeks. */
	const steady = (from: string, weeks: number): TestWorkout[] =>
		Array.from({ length: weeks }, (_, i) => i).flatMap((i) =>
			[0, 3].map((d) => ({
				at: noon(from) + (i * 7 + d) * 86_400_000,
				minutes: 30,
				exercises: [{ id: BENCH, sets: reps(80, 5) }],
			})),
		);

	test("nothing in the first weeks", () => {
		const u = createTestUser();
		add(u, steady("2026-11-30", 3));
		for (const p of ["4w", "3m", "1y", "all"] as const)
			expect(strength(u, noon("2026-12-16"), p).summary.before).toBeNull();
	});

	test("half a week is held against the same half", () => {
		const u = createTestUser();
		add(u, steady("2026-10-26", 8));
		// Tuesday: this week has only its Monday workout.
		const s = strength(u, noon("2026-12-15"), "4w");
		expect(s.summary.now.workouts).toBe(7);
		expect(s.summary.before).toMatchObject({
			workouts: 7,
			sets: 21,
			from: "2026-10-26",
			to: "2026-11-17",
		});
	});

	test("not with a period that was mostly empty", () => {
		const u = createTestUser();
		// One workout long ago, then nothing until the last three weeks.
		add(u, [...steady("2026-10-19", 1), ...steady("2026-11-23", 3)]);
		expect(strength(u, noon("2026-12-11"), "4w").summary.before).toBeNull();
	});
});

describe("planned and done", () => {
	const TODAY = noon("2026-12-20");
	function owner() {
		setSystemTime(new Date(noon("2026-12-02") - 3_600_000));
		const u = createTestUser();
		asUser(u, () => {
			createProgramme({
				daysPerWeek: 4,
				rampWeeks: 2,
				monthsOff: 6,
				startDate: "2026-12-02",
				baselines: {},
			});
			const planned = activeProgramme()?.sessions ?? [];
			addWorkouts(
				["02", "03", "04", "07", "08", "09", "12", "14", "15", "19"].map(
					(d, i) => ({
						at: noon(`2026-12-${d}`),
						routineId: planned[i].id,
						programmeId: planned[i].programmeId,
						title: planned[i].name,
						exercises: [{ id: BENCH, sets: reps(60 + i, 5, 3) }],
					}),
				),
			);
		});
		return u;
	}

	test("the same count as the weekly review, light weeks marked", () => {
		const u = owner();
		const s = strength(u, TODAY);
		for (const w of s.weeks) {
			const count = asUser(u, () => {
				const p = activeProgramme(TODAY);
				if (!p) throw new Error("no programme");
				return calendarWeek(p, w.week, TODAY);
			});
			expect([w.start, w.planned, w.plannedDone]).toEqual([
				w.start,
				count.planned,
				count.done,
			]);
			expect(w.sets).toBe(count.setsDone);
		}
		// Two ramp-in weeks of four workouts: the ninth is the first of the build.
		expect(s.weeks.map((w) => w.light)).toEqual(["ramp_in", "ramp_in", null]);
		expect(s.weeks[2].targets?.chest).toBeGreaterThan(0);
		// Ramp-in points say so and are left out of the change.
		const bench = s.lifts[0];
		expect(bench.levels.map((l) => l.counted)).toEqual([false, false, false]);
		expect(bench.change).toEqual({ status: "weeks", more: 5 });
		// So there is nothing to say about strength yet.
		expect(s.insights.map((i) => i.kind)).not.toContain("lift_up");
	});

	test("the plan ends the day its programme is archived", () => {
		const u = owner();
		const id = asUser(u, () => activeProgramme(TODAY)?.id) as string;
		setSystemTime(new Date(noon("2026-12-16")));
		asUser(u, () => archiveProgramme(id));
		const s = strength(u, noon("2026-12-30"));
		// Mon 14 and Tue 15 were lifting days; nothing is planned after.
		expect(s.weeks.map((w) => w.planned)).toEqual([2, 4, 2, null, null]);
	});

	test("no plan, no planned count", () => {
		const u = createTestUser();
		add(u, [{ at: noon("2026-12-07") }]);
		expect(strength(u, noon("2026-12-08")).weeks[0]).toMatchObject({
			planned: null,
			plannedWeek: null,
			targets: null,
			light: null,
		});
	});

	/** The first `n` sessions of the programme, done at noon on `dates`. */
	const doPlanned = (u: RequestUser, dates: string[], from = 0) =>
		asUser(u, () => {
			const planned = activeProgramme()?.sessions ?? [];
			addWorkouts(
				dates.map((d, i) => ({
					at: noon(d),
					routineId: planned[from + i].id,
					programmeId: planned[from + i].programmeId,
					title: planned[from + i].name,
					exercises: [{ id: BENCH, sets: reps(60, 5) }],
				})),
			);
		});
	const newPlan = (u: RequestUser, on: string, start: string, days = 4) => {
		setSystemTime(new Date(noon(on) - 3_600_000));
		asUser(u, () =>
			createProgramme({
				daysPerWeek: days,
				rampWeeks: 2,
				monthsOff: 6,
				startDate: start,
				baselines: {},
			}),
		);
	};
	const weekOnToday = (u: RequestUser, monday: string, now: number) =>
		asUser(u, () => {
			const p = activeProgramme(now);
			if (!p) throw new Error("no programme");
			return calendarWeek(p, dayOf(monday), now);
		});

	test("own workouts, extras and empty ones never stand in for a planned one", () => {
		const u = createTestUser();
		newPlan(u, "2026-11-30", "2026-11-30");
		doPlanned(u, [
			"2026-11-30",
			"2026-12-01",
			"2026-12-07",
			"2026-12-08",
			"2026-12-14",
			"2026-12-15",
		]);
		const first = asUser(u, () => activeProgramme()?.sessions[0]);
		add(
			u,
			["2026-12-03", "2026-12-10", "2026-12-17"].flatMap((d) => [
				{ at: noon(d), exercises: [{ id: ROW, sets: reps(40, 8) }] },
				{
					at: noon(d) + 7_200_000,
					routineId: first?.id,
					programmeId: first?.programmeId,
					planItem: `extra:${d}`,
					exercises: [{ id: ROW, sets: reps(40, 8) }],
				},
			]),
		);
		// A planned session opened and closed without a set.
		const seventh = asUser(u, () => activeProgramme()?.sessions[6]);
		add(u, [
			{
				at: noon("2026-12-18"),
				routineId: seventh?.id,
				programmeId: seventh?.programmeId,
			},
		]);
		const now = noon("2026-12-21");
		const s = strength(u, now);
		expect(
			s.weeks.map((w) => [w.workouts, w.plannedDone, w.plannedWeek]),
		).toEqual([
			[4, 2, 4],
			[4, 2, 4],
			[5, 2, 4],
			[0, 0, 4],
		]);
		expect(s.insights.map((i) => i.kind)).not.toContain("plan_met");
		// The weekly review counts by the same rule.
		expect(weekOnToday(u, "2026-12-14", now)).toMatchObject({
			planned: 4,
			done: 2,
			other: 3,
		});
		const facts = asUser(u, () => weekFacts(dayOf("2026-12-14") * DAY, now));
		expect(facts).toMatchObject({
			sessionsDone: 2,
			sessionsPlanned: 4,
			sessionsOther: 3,
		});
		expect(facts.stalled).toContain(
			"2 of 4 planned sessions done, and 3 other workouts.",
		);
	});

	test("every planned workout done says so, over more than the period", () => {
		const u = createTestUser();
		newPlan(u, "2026-11-02", "2026-11-02", 3);
		const mondays = Array.from(
			{ length: 6 },
			(_, i) => dayOf("2026-11-02") + i * 7,
		);
		doPlanned(
			u,
			mondays.flatMap((m) => [0, 2, 4].map((d) => isoOf(m + d))),
		);
		for (const period of ["4w", "all"] as const)
			expect(
				strength(u, noon("2026-12-15"), period).insights.find(
					(i) => i.kind === "plan_met",
				),
			).toEqual({ kind: "plan_met", weeks: 6 });
	});

	test("a programme that starts in the past plans no day twice", () => {
		const u = createTestUser();
		newPlan(u, "2026-11-30", "2026-11-30");
		doPlanned(u, ["2026-11-30", "2026-12-14"]);
		// Replaced on the Friday, from the Monday of the same week.
		newPlan(u, "2026-12-18", "2026-12-14");
		const now = noon("2026-12-20");
		const s = strength(u, now);
		expect(s.weeks.map((w) => w.planned)).toEqual([4, 4, 4]);
		expect(weekOnToday(u, "2026-12-14", now).planned).toBe(4);
	});

	test("a past week keeps the days a week it was planned with", () => {
		const u = createTestUser();
		newPlan(u, "2026-11-30", "2026-11-30", 5);
		doPlanned(u, ["2026-11-30"]);
		setSystemTime(new Date(noon("2026-12-16")));
		asUser(u, () => changeDaysPerWeek(3));
		// Two weeks later, one lifting day is moved for good.
		setSystemTime(new Date(noon("2026-12-28")));
		asUser(u, () => {
			const days = liftWeekdaysFor(dayOf("2026-12-28")) as number[];
			const free = [6, 5, 4, 3, 2].find((d) => !days.includes(d)) as number;
			const from = Math.max(...days);
			moveLiftingDay({
				from: isoOf(dayOf("2026-12-28") + from),
				to: isoOf(dayOf("2026-12-28") + free),
				every: true,
			});
		});
		const s = strength(u, noon("2027-01-03"));
		// The week off (7 December) had five days; this week's change starts the Monday after.
		expect(s.weeks.map((w) => [w.start, w.planned])).toEqual([
			["2026-11-30", 5],
			["2026-12-07", 5],
			["2026-12-14", 5],
			["2026-12-21", 3],
			["2026-12-28", 3],
		]);
	});

	test("moving a lifting day changes this week and later, not earlier ones", () => {
		const u = createTestUser();
		newPlan(u, "2026-11-30", "2026-11-30");
		const before = asUser(u, () => liftWeekdaysFor(dayOf("2026-12-07")));
		setSystemTime(new Date(noon("2026-12-14") - 3_600_000));
		// Friday to Sunday from now on.
		asUser(u, () =>
			moveLiftingDay({ from: "2026-12-18", to: "2026-12-20", every: true }),
		);
		asUser(u, () => {
			expect(liftWeekdaysFor(dayOf("2026-12-07"))).toEqual(before);
			expect(liftWeekdaysFor(dayOf("2026-12-14"))).toEqual([0, 1, 3, 6]);
			expect(liftWeekdaysFor(dayOf("2026-12-21"))).toEqual([0, 1, 3, 6]);
		});
	});

	test("an exercise removed from a workout counts nowhere", () => {
		const u = createTestUser();
		newPlan(u, "2026-11-30", "2026-11-30");
		const session = asUser(u, () => activeProgramme()?.sessions[0]);
		add(u, [
			{
				at: noon("2026-11-30"),
				routineId: session?.id,
				programmeId: session?.programmeId,
				exercises: [
					{ id: BENCH, sets: reps(60, 5) },
					{ id: SQUAT, sets: reps(80, 5), deleted: true },
				],
			},
		]);
		const now = noon("2026-12-01");
		const s = strength(u, now);
		const p = asUser(u, () => activeProgramme(now));
		expect({
			statistics: s.summary.now.sets,
			week: s.weeks[0].sets,
			history: asUser(u, () => listHistory(null))[0].sets,
			today: p?.recent?.[0].sets,
			programme: p?.progress[0].doneSets,
			review: weekOnToday(u, "2026-11-30", now).setsDone,
		}).toEqual({
			statistics: 3,
			week: 3,
			history: 3,
			today: 3,
			programme: 3,
			review: 3,
		});
		expect(p?.recent?.[0].exercises).toBe(1);
	});

	test("a workout is compared with the last of the same session", () => {
		const u = owner();
		const list = asUser(u, () => listHistory(null, 100)).reverse();
		// The fifth workout is week 2's first session: week 1's first came before it.
		const d = asUser(u, () => sessionDetail(list[4].id));
		expect(d.previous?.session.id).toBe(list[0].id);
		expect(d.previous?.light).toBe(true);
		expect(d.previous?.entries[0].sets).toHaveLength(3);
		expect(asUser(u, () => sessionDetail(list[0].id)).previous).toBeNull();
	});
});

test("removed exercises left the weekly volume without touching a prescription", () => {
	const u = createTestUser();
	const now = noon("2026-12-13");
	setSystemTime(new Date(noon("2026-11-30") - 3_600_000));
	asUser(u, () => {
		createProgramme({
			daysPerWeek: 4,
			rampWeeks: 2,
			monthsOff: 6,
			startDate: "2026-11-30",
			baselines: { bench: { weightKg: 80, reps: 5, rpe: null } },
		});
		const planned = activeProgramme()?.sessions ?? [];
		addWorkouts(
			[
				"2026-11-30",
				"2026-12-01",
				"2026-12-03",
				"2026-12-07",
				"2026-12-08",
			].map((d, i) => ({
				at: noon(d),
				routineId: planned[i].id,
				programmeId: planned[i].programmeId,
				exercises: [
					{ id: BENCH, sets: reps(60 + i * 2.5, 8) },
					{ id: ROW, sets: reps(50, 10) },
					{ id: SQUAT, sets: reps(150, 5), deleted: true },
				],
			})),
		);
	});
	setSystemTime(new Date(now));
	/** All the phone prescribes from, every prescription left in the programme, and the week's volume. */
	const read = () =>
		asUser(u, () => {
			const boot = bootstrap();
			return {
				boot,
				next: boot.programme?.sessions
					.filter((x) => !x.doneSessionId)
					.map((x) =>
						x.exercises.map((e) =>
							prescriptionFor(ctxFor(boot, x.id, now), e.exerciseId, e),
						),
					),
				volume: weeklyVolume(dayOf("2026-12-07") * DAY, now, null),
			};
		});
	const withRows = read();
	expect(withRows.next?.length).toBeGreaterThan(3);
	expect(withRows.boot.lastPerformance[SQUAT]).toBeUndefined();
	expect(withRows.boot.liftStates[SQUAT]).toBeUndefined();
	// Two workouts of three bench and three row sets, as before; no squats.
	const done = Object.fromEntries(
		withRows.volume.map((v) => [v.group, v.done]),
	);
	expect(done).toMatchObject({ chest: 6, back: 6, quads: 0 });
	// With the removed sets really gone, everything is still the same.
	db.delete(setLogs)
		.where(and(eq(setLogs.userId, u.id), eq(setLogs.exerciseId, SQUAT)))
		.run();
	expect(read()).toEqual(withRows);
});

test("older workouts of an exercise come a page at a time", () => {
	const u = createTestUser();
	const first = noon("2026-06-01");
	add(
		u,
		Array.from({ length: 23 }, (_, i) => ({
			at: first + i * 7 * 86_400_000,
			exercises: [{ id: BENCH, sets: reps(80 + i, 5) }],
		})),
	);
	asUser(u, () => {
		const d = exerciseDetail(BENCH);
		expect([d.sessions.length, d.more, d.points?.length]).toEqual([
			10,
			true,
			23,
		]);
		const seen = d.sessions.map((s) => s.sessionId);
		let page = exerciseSessionsBefore(BENCH, d.sessions[9].startedAt);
		seen.push(...page.sessions.map((s) => s.sessionId));
		page = exerciseSessionsBefore(BENCH, page.sessions[9].startedAt);
		seen.push(...page.sessions.map((s) => s.sessionId));
		expect(page.more).toBe(false);
		expect(new Set(seen).size).toBe(23);
	});
});

describe("Health & energy", () => {
	function healthUser(running: boolean) {
		const u = createTestUser();
		const { onboardedAt: _o, ...health } = defaultHealthProfile(0);
		const { at: _a, ...screen } = health.screen;
		asUser(u, () => {
			saveGoal({
				goal: "health",
				health: { ...health, screen, days: [0, 2, 4], tz: "Europe/Stockholm" },
			});
			saveUiPrefs({ running });
		});
		return u;
	}

	const seed = (u: RequestUser) =>
		asUser(u, () => {
			addWorkouts([
				{
					at: noon("2026-12-07"),
					minutes: 25,
					planItem: "2026-12-07:S-A",
					title: "Strength A",
					exercises: [{ id: PULLUP, sets: [{ reps: 8 }] }],
				},
				{
					at: noon("2026-12-08"),
					minutes: 10,
					planItem: "2026-12-07:M1",
					title: "Mobility",
				},
				// Opened and closed without a set: nothing was done.
				{ at: noon("2026-12-09") },
			]);
			const act = (kind: string, date: string, minutes: number) =>
				db
					.insert(activities)
					.values({
						id: randomUUID(),
						userId: u.id,
						kind,
						date,
						startedAt: noon(date),
						minutes,
						intensity: "moderate",
						createdAt: noon(date),
					})
					.run();
			act("brisk_walk", "2026-12-08", 30);
			act("easy_run", "2026-12-10", 20);
			db.insert(runs)
				.values({
					id: randomUUID(),
					userId: u.id,
					source: "manual",
					startedAt: noon("2026-12-11"),
					tz: "Europe/Stockholm",
					durationS: 900,
					distanceM: 2000,
					createdAt: noon("2026-12-11"),
					updatedAt: noon("2026-12-11"),
				})
				.run();
		});

	test("what was done, without loads, records or comparisons", () => {
		const u = healthUser(false);
		seed(u);
		setSystemTime(new Date(noon("2026-12-12")));
		const s = asUser(u, () => stats("4w")) as HealthStats;
		expect(s.goal).toBe("health");
		expect(s.totals).toEqual({
			workouts: 2,
			activities: 1,
			minutes: 65,
			days: 2,
		});
		expect(s.kinds).toEqual([
			{ kind: "brisk_walk", count: 1, minutes: 30 },
			{ kind: "strength", count: 1, minutes: 25 },
			{ kind: "mobility", count: 1, minutes: 10 },
		]);
		expect(s.days.map((d) => [d.date, d.minutes])).toEqual([
			["2026-12-07", 25],
			["2026-12-08", 40],
		]);
		expect(s.exercises).toMatchObject([{ exerciseId: PULLUP, workouts: 1 }]);
		// Running hidden: no trace of it, nor of any load, record or shortfall.
		expect(JSON.stringify(s)).not.toMatch(
			/run|kg|e1rm|record|before|planned|target|rir|rpe/i,
		);
		const id = asUser(u, () => listHistory(null))[0].id;
		expect(asUser(u, () => sessionDetail(id)).previous).toBeNull();
	});

	test("with running shown its runs count too", () => {
		const u = healthUser(true);
		seed(u);
		setSystemTime(new Date(noon("2026-12-12")));
		const s = asUser(u, () => stats("4w")) as HealthStats;
		expect(s.totals).toMatchObject({ activities: 3, minutes: 100, days: 4 });
	});

	test("nothing yet", () => {
		const u = healthUser(false);
		const s = asUser(u, () => stats("3m")) as HealthStats;
		expect(s.firstDay).toBeNull();
		expect(s.totals.workouts).toBe(0);
	});
});

test("an unknown period is refused", async () => {
	const u = createTestUser();
	const get = (q: string) =>
		handleApi(
			new Request(`${ORIGIN}/api/stats${q}`, { headers: headersFor(u) }),
		);
	expect((await get("?period=9y")).status).toBe(400);
	expect((await get("")).status).toBe(200);
	expect((await handleApi(new Request(`${ORIGIN}/api/stats`))).status).toBe(
		401,
	);
});
