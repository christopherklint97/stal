import { describe, expect, test } from "bun:test";
import {
	defaultLiftWeekdays,
	fitWeekdays,
	liftWeek,
	moveLiftDay,
	validWeekdays,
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
		const w = week(MON + 4);
		expect(w.days[3].status).toBe("missed");
		expect(w.today).toMatchObject({ status: "planned", name: "Lower 1" });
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
});
