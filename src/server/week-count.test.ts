// How often he lifts comes from the calendar week (its lifting days and the plan's workouts in it),
// never from the programme week's session count. Regression: a 4-day programme started on a
// Wednesday runs a day out of step with the calendar, so the weekly review read four workouts
// in a week as "3 of 4 planned sessions done".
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
import { addWorkouts } from "#/test/workouts.ts";
import { weekFacts } from "./coach/review.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { activeProgramme, calendarWeek, createProgramme } from "./programme.ts";

beforeAll(() => ensureExercises(db));
afterEach(() => setSystemTime());

const at = (iso: string) => Date.parse(`${iso}T11:00:00Z`);

/** 4 days a week from Wednesday 2 December, the programme's sessions done on `dates` in order. */
function owner(dates: string[]) {
	setSystemTime(new Date(at("2026-12-02") - 3_600_000));
	const u = createTestUser();
	asUser(u, () => {
		createProgramme({
			daysPerWeek: 4,
			rampWeeks: 3,
			monthsOff: 6,
			startDate: "2026-12-02",
			baselines: {},
		});
		const planned = activeProgramme()?.sessions ?? [];
		addWorkouts(
			dates.map((date, i) => ({
				at: at(date),
				minutes: 60,
				routineId: planned[i].id,
				programmeId: planned[i].programmeId,
				title: planned[i].name,
				exercises: [{ id: "Barbell_Squat", sets: [{ kg: 60, reps: 5 }] }],
			})),
		);
	});
	return u;
}

describe("sessions per week follow the calendar, not the programme week", () => {
	test("four workouts in the week of 7 December are 4 of 4, not 3 of 4", () => {
		// Lifting days Mon/Tue/Thu/Fri; he trained Wed–Fri, then Mon, Tue, Wed and Sat.
		const u = owner([
			"2026-12-02",
			"2026-12-03",
			"2026-12-04",
			"2026-12-07",
			"2026-12-08",
			"2026-12-09",
			"2026-12-12",
		]);
		// Sunday 13 December, 18:13 in Stockholm: the scheduled review.
		const now = Date.parse("2026-12-13T17:13:00Z");
		setSystemTime(new Date(now));
		const facts = asUser(u, () => weekFacts(dayOf("2026-12-07"), now));
		// The programme week (week 2) still has one session to go: it is not the count.
		const p = asUser(u, () => activeProgramme(now));
		expect(p?.currentWeek).toBe(2);
		expect(p?.progress.find((w) => w.week === 2)?.doneSessions).toBe(3);
		expect(facts.sessionsDone).toBe(4);
		expect(facts.sessionsPlanned).toBe(4);
		expect(facts.stalled.join(" ")).not.toContain("planned sessions");
		expect(facts.improved).toContain("4 of 4 planned sessions done.");
	});

	test("a week with a lifting day not made up still says so", () => {
		const u = owner([
			"2026-12-02",
			"2026-12-03",
			"2026-12-04",
			"2026-12-07",
			"2026-12-08",
		]);
		const now = Date.parse("2026-12-13T17:13:00Z");
		setSystemTime(new Date(now));
		const facts = asUser(u, () => weekFacts(dayOf("2026-12-07"), now));
		expect(facts.sessionsDone).toBe(2);
		expect(facts.sessionsPlanned).toBe(4);
		expect(facts.stalled).toContain("2 of 4 planned sessions done.");
		// The sets of the two missed ones are planned too, not only those of the two done.
		const sessions = asUser(u, () => activeProgramme(now))?.sessions ?? [];
		const sets = (list: typeof sessions) =>
			list.flatMap((x) => x.exercises).reduce((n, e) => n + e.sets, 0);
		expect(facts.setsDone).toBe(2);
		expect(facts.setsPlanned).toBe(sets(sessions.slice(3, 7)));
	});

	test("the first week plans only the lifting days from the start on", () => {
		const u = owner(["2026-12-02", "2026-12-03", "2026-12-04"]);
		const now = Date.parse("2026-12-06T17:00:00Z");
		setSystemTime(new Date(now));
		const week = asUser(u, () => {
			const p = activeProgramme(now);
			if (!p) throw new Error("no programme");
			return calendarWeek(p, Date.UTC(2026, 10, 30) / 86_400_000, now);
		});
		// Thursday and Friday were lifting days; Wednesday's workout came on top.
		expect(week).toMatchObject({ planned: 2, done: 3 });
	});
});
