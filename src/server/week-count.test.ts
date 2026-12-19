// How often he lifts comes from the calendar week (its lifting days and every workout in it),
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
import { sessions } from "#/db/schema/index.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { weekFacts } from "./coach/review.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { activeProgramme, calendarWeek, createProgramme } from "./programme.ts";

beforeAll(() => ensureExercises(db));
afterEach(() => setSystemTime());

const TZ = "Europe/Stockholm";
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
		dates.forEach((date, i) => {
			const r = planned[i];
			db.insert(sessions)
				.values({
					id: crypto.randomUUID(),
					userId: u.id,
					routineId: r.id,
					programmeId: r.programmeId,
					title: r.name,
					startedAt: at(date),
					endedAt: at(date) + 3_600_000,
					tz: TZ,
					updatedAt: at(date),
					createdAt: at(date),
				})
				.run();
		});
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
		const facts = asUser(u, () => weekFacts(Date.UTC(2026, 11, 7), now));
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
		const facts = asUser(u, () => weekFacts(Date.UTC(2026, 11, 7), now));
		expect(facts.sessionsDone).toBe(2);
		expect(facts.sessionsPlanned).toBe(4);
		expect(facts.stalled).toContain("2 of 4 planned sessions done.");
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
		// Thursday and Friday were lifting days; Wednesday's workout was extra.
		expect(week).toMatchObject({ planned: 2, done: 3 });
	});
});
