// The weekly review and the coach's week numbers: the user's own calendar weeks.
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { db } from "#/db/index.ts";
import { coachReviews } from "#/db/schema/index.ts";
import { dayOf } from "#/engine/run/days.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { addWorkouts, type TestSet } from "#/test/workouts.ts";
import { mine } from "../context.ts";
import { volumeLoad } from "../engine.ts";
import { env } from "../env.ts";
import { ensureExercises } from "../exercise-seed.ts";
import { activeProgramme, createProgramme } from "../programme.ts";
import { createRunPlan, runPlanInput } from "../run/plan.ts";
import { createManualRun, manualRunInput } from "../run/runs.ts";
import { stats } from "../stats.ts";
import { saveCoachSettings } from "./client.ts";
import {
	createReview,
	latestReview,
	maybeScheduledReview,
	weekFacts,
} from "./review.ts";
import { loadCoachData, TOOLS } from "./tools.ts";

beforeAll(() => ensureExercises(db));
afterEach(() => setSystemTime());

const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const MONDAY = dayOf("2026-12-07");

const sets = (n: number, kg: number, reps: number): TestSet[] =>
	Array.from({ length: n }, () => ({ kg, reps, rir: 2 }));

/** Four days a week from Monday 30 November. */
const programme = () =>
	createProgramme({
		daysPerWeek: 4,
		rampWeeks: 2,
		monthsOff: 6,
		startDate: "2026-11-30",
		baselines: {},
	});

const tool = (name: string, args: Record<string, unknown>, now: number) =>
	TOOLS[name].run(args, {
		data: loadCoachData(now),
		conversationId: null,
	});

describe("weeks start at midnight where the user is", () => {
	/** Half past midnight on Monday in Stockholm: still Sunday in UTC. */
	const lateNight = Date.parse("2026-12-06T23:30:00Z");
	const now = Date.parse("2026-12-09T12:00:00Z");
	const user = () => {
		setSystemTime(new Date(now));
		const u = createTestUser();
		asUser(u, () => {
			programme();
			addWorkouts([
				{
					at: Date.parse("2026-12-01T17:00:00Z"),
					exercises: [{ id: BENCH, sets: sets(2, 55, 8) }],
				},
				{ at: lateNight, exercises: [{ id: BENCH, sets: sets(3, 60, 8) }] },
			]);
		});
		return u;
	};

	test("the review counts its sets and records in the week of the workout", () => {
		const facts = asUser(user(), () => weekFacts(MONDAY, now));
		expect(facts.weekStart).toBe("2026-12-07");
		expect(facts.sessionsDone + (facts.sessionsOther ?? 0)).toBe(1);
		expect(facts.setsDone).toBe(3);
		expect(facts.volume.find((v) => v.group === "chest")?.done).toBe(3);
		expect(facts.prs.length).toBeGreaterThan(0);
	});

	test("the coach's history and volume put it in the same week", () => {
		asUser(user(), () => {
			expect(tool("get_training_history", { weeks: 2 }, now)).toMatchObject({
				weeks: [
					{ weekStarting: "2026-11-30", workingSets: 2 },
					{ weekStarting: "2026-12-07", workingSets: 3 },
				],
			});
			const week = tool("get_weekly_volume", {}, now) as {
				weekStarting: string;
				groups: { group: string; hardSets: number }[];
			};
			expect(week.weekStarting).toBe("2026-12-07");
			expect(week.groups.find((g) => g.group === "chest")?.hardSets).toBe(3);
		});
	});
});

test("a rep record reads as weight times reps, in both languages", () => {
	const now = Date.parse("2026-12-09T12:00:00Z");
	const improved = (locale: "en" | "sv") =>
		asUser(createTestUser(undefined, "member", locale), () => {
			addWorkouts([
				{
					at: Date.parse("2026-12-01T17:00:00Z"),
					exercises: [
						{ id: BENCH, sets: [...sets(1, 90, 3), ...sets(1, 55, 8)] },
					],
				},
				{
					at: Date.parse("2026-12-08T17:00:00Z"),
					exercises: [{ id: BENCH, sets: sets(1, 62.5, 8) }],
				},
			]);
			return weekFacts(MONDAY, now).improved.join("\n");
		});
	expect(improved("en")).toContain("New reps record on");
	expect(improved("en")).toContain(": 62.5 kg × 8.");
	expect(improved("sv")).toContain(": 62,5 kg × 8.");
});

test("only direct sets are held against a target: benching isn't triceps work", () => {
	const now = Date.parse("2026-12-13T17:00:00Z");
	setSystemTime(new Date(now));
	asUser(createTestUser(), () => {
		programme();
		addWorkouts([
			{
				at: Date.parse("2026-12-08T17:00:00Z"),
				exercises: [{ id: BENCH, sets: sets(9, 60, 8) }],
			},
		]);
		const facts = weekFacts(MONDAY, now);
		const review = Object.fromEntries(facts.volume.map((v) => [v.group, v]));
		expect(review.triceps.target).toBeGreaterThan(0);
		expect(review.triceps.done).toBe(0);
		expect(review.chest.done).toBe(9);
		expect(facts.stalled.join(" ")).toContain(
			`triceps 0/${review.triceps.target}`,
		);

		const coach = tool("get_weekly_volume", {}, now) as {
			groups: { group: string; hardSets: number }[];
		};
		expect(coach.groups.find((g) => g.group === "triceps")?.hardSets).toBe(0);

		const s = stats("4w", now);
		if (s.goal !== "strength") throw new Error("strength statistics expected");
		expect(s.weeks.at(-1)?.groups).toEqual({ chest: 9 });
		expect(s.muscles.map((m) => m.group)).toEqual(["chest"]);

		// How hard the week was still counts the muscles that helped.
		const load = volumeLoad(Date.parse("2026-12-07"), now);
		expect(load).toMatchObject({ chest: 9, triceps: 4.5 });
	});
});

describe("the automatic review, Monday morning", () => {
	const key = env.OPENROUTER_API_KEY;
	const settable = env as { OPENROUTER_API_KEY?: string };
	beforeAll(() => {
		settable.OPENROUTER_API_KEY = "test-key";
	});
	afterAll(() => {
		settable.OPENROUTER_API_KEY = key;
	});
	const summary = { summary: "A week.", improved: [], stalled: [], focus: [] };
	const model = async () => ({
		message: { content: JSON.stringify(summary) },
		usage: {},
	});
	const run = async (iso: string) => {
		const now = Date.parse(iso);
		setSystemTime(new Date(now));
		return await maybeScheduledReview(now, model);
	};
	const list = () =>
		db.select().from(coachReviews).where(mine(coachReviews)).all();
	const review = (iso: string) => {
		const now = Date.parse(iso);
		setSystemTime(new Date(now));
		return createReview({ trigger: "manual", now, transport: model });
	};

	/** Workouts of the plan at 18:00 in Stockholm, in order. */
	const lifter = (dates: string[]) => {
		setSystemTime(new Date("2026-11-30T08:00:00Z"));
		const u = createTestUser();
		asUser(u, () => {
			saveCoachSettings({ monthlyCapUsd: 100, weeklyReviewAuto: true });
			programme();
			train(dates);
		});
		return u;
	};
	const train = (dates: string[]) => {
		const open = (activeProgramme()?.sessions ?? []).filter(
			(s) => !s.doneSessionId,
		);
		addWorkouts(
			dates.map((date, i) => ({
				at: Date.parse(`${date}T17:00:00Z`),
				routineId: open[i].id,
				programmeId: open[i].programmeId,
				exercises: [{ id: BENCH, sets: sets(3, 60, 8) }],
			})),
		);
	};
	const WEEK_1 = ["2026-11-30", "2026-12-01", "2026-12-03", "2026-12-04"];

	test("covers the week that just ended, from 06:00, once", async () => {
		await asUser(lifter(WEEK_1), async () => {
			expect(await run("2026-12-06T20:00:00Z")).toBe(false);
			expect(await run("2026-12-07T04:59:00Z")).toBe(false);
			expect(await run("2026-12-07T05:00:00Z")).toBe(true);
			expect(await run("2026-12-07T06:00:00Z")).toBe(false);
			expect(await run("2026-12-09T06:00:00Z")).toBe(false);
			expect(list()).toHaveLength(1);
			expect(list()[0]).toMatchObject({
				weekStart: "2026-11-30",
				trigger: "scheduled",
				facts: { sessionsDone: 4, sessionsPlanned: 4 },
			});
		});
	});

	test("a missed Monday is made up for, and later workouts stay out of it", async () => {
		const facts = async (dates: string[], iso: string) =>
			await asUser(lifter(dates), async () => {
				expect(await run(iso)).toBe(true);
				return list()[0].facts;
			});
		const monday = await facts(WEEK_1, "2026-12-07T05:30:00Z");
		const thursday = await facts(
			[...WEEK_1, "2026-12-07", "2026-12-08"],
			"2026-12-10T05:30:00Z",
		);
		expect(thursday).toEqual(monday);
	});

	test("a review made by hand is redone only when training came after it", async () => {
		const u = lifter(WEEK_1.slice(0, 3));
		await asUser(u, async () => {
			await review("2026-12-03T19:00:00Z");
			setSystemTime(new Date("2026-12-04T19:00:00Z"));
			train(["2026-12-04"]);
			expect(await run("2026-12-07T05:30:00Z")).toBe(true);
			expect(list().map((r) => r.weekStart)).toEqual([
				"2026-11-30",
				"2026-11-30",
			]);
			expect(latestReview()?.facts.sessionsDone).toBe(4);
		});
		await asUser(lifter(WEEK_1), async () => {
			await review("2026-12-06T19:00:00Z");
			expect(await run("2026-12-07T05:30:00Z")).toBe(false);
			expect(list()).toHaveLength(1);
			// By hand on a Monday is the new week, as before.
			expect((await review("2026-12-07T09:00:00Z")).weekStart).toBe(
				"2026-12-07",
			);
		});
	});

	test("no review of a week before the first workout", async () => {
		await asUser(lifter(["2026-12-07"]), async () => {
			expect(await run("2026-12-08T09:00:00Z")).toBe(false);
			expect(await run("2026-12-14T09:00:00Z")).toBe(true);
		});
	});

	test("its targets are that week's, and the week ahead is the one after", async () => {
		// Two ramp-in weeks done: the programme has moved on to the first build week.
		const WEEK_2 = ["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11"];
		const u = lifter([...WEEK_1, ...WEEK_2]);
		asUser(u, () => {
			const now = Date.parse("2026-12-14T05:30:00Z");
			const p = activeProgramme(now);
			expect(p?.currentWeek).toBe(3);
			const facts = weekFacts(MONDAY, now);
			const chest = facts.volume.find((v) => v.group === "chest");
			expect(chest?.target).toBeLessThan(p?.targets?.chest ?? 0);
			expect(facts.nextWeek).toEqual({ week: 3, phase: "build" });
			expect(facts.focus).toContain(
				"Week 3 (build): hit every planned session.",
			);
		});
	});

	test("one session left over doesn't make the week ahead the old one", () => {
		const u = lifter([...WEEK_1, "2026-12-07", "2026-12-08", "2026-12-10"]);
		const next = (iso: string) =>
			asUser(u, () => weekFacts(MONDAY, Date.parse(iso)).nextWeek?.week);
		expect(next("2026-12-14T05:30:00Z")).toBe(3);
		// By hand on Thursday evening, with Friday's session still to come.
		expect(next("2026-12-10T19:00:00Z")).toBe(3);
	});

	test("runs planned in a finished week still count once it is over", () => {
		setSystemTime(new Date("2026-11-30T08:00:00Z"));
		const u = createTestUser();
		asUser(u, () => {
			createRunPlan(
				runPlanInput.parse({
					goal: "run30",
					startDate: "2026-11-30",
					ready: true,
				}),
			);
			setSystemTime(new Date("2026-12-01T19:00:00Z"));
			createManualRun(
				manualRunInput.parse({
					date: "2026-12-01T18:00",
					tz: "Europe/Stockholm",
					durationMin: 25,
					distanceKm: 3,
				}),
			);
			const now = Date.parse("2026-12-07T05:30:00Z");
			setSystemTime(new Date(now));
			const { running, stalled } = weekFacts(dayOf("2026-11-30"), now);
			expect(running).toMatchObject({ runsDone: 1, runsPlanned: 3 });
			expect(stalled.join(" ")).toContain("1 of 3 planned runs done");
		});
	});

	test("a run plan made or starting after the week planned nothing in it", () => {
		const now = Date.parse("2026-12-28T05:10:00Z");
		for (const [made, startDate] of [
			["2026-12-28T04:30:00Z", "2026-12-28"],
			["2026-12-28T04:30:00Z", "2026-12-21"],
			["2026-12-23T09:00:00Z", "2026-12-28"],
		])
			asUser(createTestUser(), () => {
				setSystemTime(new Date(made));
				createRunPlan(
					runPlanInput.parse({ goal: "run30", startDate, ready: true }),
				);
				setSystemTime(new Date(now));
				const { running, stalled } = weekFacts(dayOf("2026-12-21"), now);
				expect(running?.runsPlanned ?? null).toBeNull();
				expect(stalled.join(" ")).not.toContain("planned runs");
			});
	});
});

test("the coach's lift trend leaves out the ramp-in, like the statistics", () => {
	setSystemTime(new Date("2026-11-30T08:00:00Z"));
	const DAY = 86_400_000;
	const u = createTestUser();
	asUser(u, () => {
		programme();
		// Two ramp-in weeks at rising loads, then build weeks adding 1 kg a week.
		const kg = [50, 62, 75, 76, 77, 78, 79, 80, 81];
		const plan = activeProgramme()?.sessions ?? [];
		const first = Date.parse("2026-11-30T17:00:00Z");
		addWorkouts(
			kg.map((load, week) => {
				const s = plan.find((x) => x.week === Math.min(week + 1, 5));
				return {
					at: first + week * 7 * DAY,
					routineId: s?.id,
					programmeId: s?.programmeId,
					exercises: [{ id: BENCH, sets: sets(3, load, 5) }],
				};
			}),
		);
		const trend = (weeks: number) => {
			const now = first + (weeks - 1) * 7 * DAY + DAY;
			setSystemTime(new Date(now));
			const { lifts } = tool(
				"get_lift_trends",
				{ exerciseIds: [BENCH] },
				now,
			) as {
				lifts: {
					trendPctPerWeek: number | null;
					ordinaryWeeksNeededForTrend: number | null;
				}[];
			};
			const s = stats("3m", now);
			const change =
				s.goal === "strength"
					? s.lifts.find((l) => l.exerciseId === BENCH)?.change
					: null;
			return { coach: lifts[0], change };
		};
		// From 50 to 76 kg is the plan letting go, not a trend.
		const early = trend(4);
		expect(early.change?.status).toBe("weeks");
		expect(early.coach.trendPctPerWeek).toBeNull();
		expect(early.coach.ordinaryWeeksNeededForTrend).toBeGreaterThan(0);

		const later = trend(9);
		if (later.change?.status !== "ok") throw new Error("a trend by now");
		expect(later.coach.trendPctPerWeek).toBeCloseTo(
			later.change.pct / later.change.weeks,
			0,
		);
		expect(later.coach.trendPctPerWeek).toBeGreaterThan(0.5);
		expect(later.coach.trendPctPerWeek).toBeLessThan(2);
	});
});
