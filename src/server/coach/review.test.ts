// The weekly review and the coach's week numbers: the user's own calendar weeks.
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { db } from "#/db/index.ts";
import { dayOf } from "#/engine/run/days.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { addWorkouts, type TestSet } from "#/test/workouts.ts";
import { ensureExercises } from "../exercise-seed.ts";
import { createProgramme } from "../programme.ts";
import { weekFacts } from "./review.ts";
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
