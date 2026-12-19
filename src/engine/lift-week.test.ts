import { describe, expect, test } from "bun:test";
import {
	defaultLiftWeekdays,
	fitWeekdays,
	liftWeek,
	moveLiftDay,
	validWeekdays,
	weekCount,
} from "./lift-week.ts";
import { dayOf } from "./run/days.ts";

// The owner's programme: 4 days a week, started on Wednesday 2026-12-02 (the week of Monday 30
// November), Upper 1 done that day.
const MON = dayOf("2026-11-30");
const WED = MON + 2;
const next = ["Lower 1", "Upper 2", "Lower 2", "Upper 3", "Lower 3"].map(
	(name) => ({ id: name, name }),
);
const four = defaultLiftWeekdays(4);
const week = (
	today: number,
	over: Partial<Parameters<typeof liftWeek>[0]> = {},
) =>
	liftWeek({
		today,
		startDay: WED,
		weekdaysFor: () => four,
		done: [{ day: WED, id: "s1", title: "Upper 1" }],
		next,
		...over,
	});

describe("extra workouts on top of the plan", () => {
	const extra = (day: number) => ({
		day,
		id: `x${day}`,
		title: "Extra: Upper 1",
		extra: true,
	});
	test("on a lifting day still to come: the planned session stays due there", () => {
		// Thursday: an extra done in the morning, Lower 1 still planned for the day.
		const w = week(WED + 1, {
			done: [{ day: WED, id: "s1", title: "Upper 1" }, extra(WED + 1)],
		});
		expect(w.today).toMatchObject({ status: "planned", routineId: "Lower 1" });
		expect(w.next?.routineId).toBe("Lower 1");
	});
	test("on a day off: a workout done, and it makes up a lifting day that passed", () => {
		// Nothing on Thursday or Friday; the extra on Saturday makes up Thursday.
		const w = week(WED + 4, { done: [extra(WED + 3)] });
		expect(w.days[WED + 3 - MON]).toMatchObject({ status: "done" });
		expect(w.days[WED + 1 - MON].status).toBe("rest");
		expect(w.days[WED + 2 - MON].status).toBe("missed");
	});
	test("a second workout on a lifting day makes up one that passed, too", () => {
		const w = week(WED + 4, {
			done: [{ day: WED + 2, id: "s2", title: "Upper 1" }, extra(WED + 2)],
		});
		expect(w.days[WED + 1 - MON].status).toBe("rest");
		expect(
			week(WED + 4, { done: [{ day: WED + 2, id: "s2", title: "Upper 1" }] })
				.days[WED + 1 - MON].status,
		).toBe("missed");
		expect(w.days[WED + 2 - MON].status).toBe("done");
	});
});

describe("the lifting week", () => {
	test("right after a workout: done today, and the next session on its day", () => {
		const w = week(WED);
		expect(four).toEqual([0, 1, 3, 4]);
		expect(w.today).toMatchObject({ status: "done", name: "Upper 1" });
		expect(w.next).toEqual({
			day: WED + 1,
			routineId: "Lower 1",
			name: "Lower 1",
		});
		expect(w.days.map((d) => d.status)).toEqual([
			// Monday and Tuesday were before the start: not missed.
			"rest",
			"rest",
			"done",
			"planned",
			"planned",
			"rest",
			"rest",
		]);
		expect(w.days[4].name).toBe("Upper 2");
	});

	test("a rest day: the next session is on the next lifting day, next week too", () => {
		const done = [
			{ day: WED, id: "s1", title: "Upper 1" },
			{ day: WED + 1, id: "s2", title: "Lower 1" },
			{ day: WED + 2, id: "s3", title: "Upper 2" },
		];
		const w = week(MON + 5, { done, next: next.slice(2) });
		expect(w.today.status).toBe("rest");
		expect(w.next).toMatchObject({ day: MON + 7, name: "Lower 2" });
	});

	test("a missed day is marked, and its session moves to the next lifting day", () => {
		const w = week(MON + 4, { done: [] });
		expect(w.days[3].status).toBe("missed");
		expect(w.today).toMatchObject({ status: "planned", name: "Lower 1" });
		// Wednesday's workout (a day off) stands in for the passed Thursday.
		expect(week(MON + 4).days[3].status).toBe("rest");
	});

	test("a lifting day: the next session is due today", () => {
		const w = week(MON + 3);
		expect(w.today).toMatchObject({ status: "planned", routineId: "Lower 1" });
		expect(w.next?.day).toBe(MON + 3);
	});

	test("moved days: a week's own pattern, the next week back to normal", () => {
		const moved = moveLiftDay(four, MON + 3, MON + 5);
		expect(moved).toEqual([0, 1, 4, 5]);
		const w = week(WED, {
			weekdaysFor: (wk) => (wk === MON ? (moved as number[]) : four),
		});
		expect(w.days.map((d) => d.status)).toEqual([
			"rest",
			"rest",
			"done",
			"rest",
			"planned",
			"planned",
			"rest",
		]);
		expect(w.next).toMatchObject({ day: MON + 4, name: "Lower 1" });
	});

	test("a move is from a lifting day to a free day", () => {
		expect(moveLiftDay(four, MON + 2, MON + 5)).toBeNull();
		expect(moveLiftDay(four, MON + 3, MON + 4)).toBeNull();
	});

	test("a stored pattern counts only with the days a week it was made for", () => {
		expect(validWeekdays([0, 1, 3, 4], 4)).toEqual([0, 1, 3, 4]);
		expect(validWeekdays([0, 2, 4], 4)).toBeNull();
		expect(validWeekdays([4, 0, 2], 3)).toEqual([0, 2, 4]);
		expect(validWeekdays(undefined, 3)).toBeNull();
		for (const n of [3, 4, 5, 6]) {
			expect(defaultLiftWeekdays(n)).toHaveLength(n);
			// Always at least one day off.
			expect(defaultLiftWeekdays(n).length).toBeLessThan(7);
		}
	});

	test("his days fitted to a new days a week: his kept, the default deciding", () => {
		// Fewer: the default's days stay first (Mon/Wed/Fri for three).
		expect(fitWeekdays([0, 1, 3, 5], 3)).toEqual([0, 1, 3]);
		expect(fitWeekdays([1, 2, 4, 6], 3)).toEqual([1, 2, 4]);
		// More: his days plus the default's next ones.
		expect(fitWeekdays([1, 3, 5], 4)).toEqual([0, 1, 3, 5]);
		expect(fitWeekdays([0, 2, 4], 5)).toEqual([0, 1, 2, 4, 5]);
		expect(fitWeekdays([0, 2, 4], 3)).toEqual([0, 2, 4]);
	});

	test("four workouts in a week are four, whichever days: off-day ones stand in for missed days", () => {
		// Lifting days Mon/Tue/Thu/Fri; he trained Mon, Tue, Wed and Sat.
		const MON2 = MON + 7;
		const done = [0, 1, 2, 5].map((k, i) => ({
			day: MON2 + k,
			id: `s${i}`,
			title: `S${i}`,
		}));
		const w = week(MON2 + 6, { done, next: next.slice(0, 2) });
		expect(w.days.map((d) => d.status)).toEqual([
			"done",
			"done",
			"done",
			"rest",
			"rest",
			"done",
			"rest",
		]);
		// One off-day workout for two passed lifting days: the first stays covered, one missed.
		const fewer = done.filter((s) => s.day !== MON2 + 5);
		expect(
			week(MON2 + 6, { done: fewer, next }).days.map((d) => d.status),
		).toEqual(["done", "done", "done", "rest", "missed", "rest", "rest"]);
	});

	test("a calendar week's count: its lifting days so far against every workout in it", () => {
		const MON2 = MON + 7;
		const count = (today: number, doneDays: number[], startDay = WED) =>
			weekCount({ week: MON2, today, startDay, weekdays: four, doneDays });
		// The owner's week of 7 December: four workouts, two of them on days off.
		const doneDays = [0, 1, 2, 5].map((k) => MON2 + k);
		expect(count(MON2 + 6, doneDays)).toEqual({ planned: 4, done: 4 });
		// Mid-week only the days so far are planned; later workouts don't count yet.
		expect(count(MON2 + 2, doneDays)).toEqual({ planned: 2, done: 3 });
		// The first week only plans the days from the programme's start on.
		expect(
			weekCount({
				week: MON,
				today: MON + 6,
				startDay: WED,
				weekdays: four,
				doneDays: [WED, WED + 1, WED + 2],
			}),
		).toEqual({ planned: 2, done: 3 });
	});
});
