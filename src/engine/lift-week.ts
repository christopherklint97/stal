// The lifting week on the calendar: which days are lifting days, rest days, done or missed, and
// when the next session is. The programme is completion-based (a missed session shifts, it is
// never skipped), so the next sessions in order go on the open lifting days from today on. How
// often he lifts comes from these days, never from how many sessions a programme week holds.

import { weekday, weekOf } from "./run/days.ts";
import { DEFAULT_LIFT_WEEKDAYS } from "./run/schedule.ts";

/** The lifting weekdays (Mon = 0) for a number of days a week, 3–6 (design choice). */
export function defaultLiftWeekdays(daysPerWeek: number): number[] {
	return DEFAULT_LIFT_WEEKDAYS[daysPerWeek] ?? DEFAULT_LIFT_WEEKDAYS[3];
}

/** A stored weekday pattern counts only when it matches the days-a-week setting. */
export function validWeekdays(
	days: readonly number[] | null | undefined,
	daysPerWeek: number,
): number[] | null {
	if (!days) return null;
	const set = [...new Set(days)]
		.filter((d) => d >= 0 && d <= 6)
		.sort((x, y) => x - y);
	// At least one day off a week (02 §8.6).
	return set.length === daysPerWeek && set.length < 7 ? set : null;
}

export type LiftWeekDay = {
	day: number;
	status: "done" | "planned" | "missed" | "rest";
	/** Session title (done) or the programme session planned for it. */
	name: string | null;
	/** Done: the logged session. */
	sessionId: string | null;
	/** Planned: the programme session (routine) id. */
	routineId: string | null;
};

export type LiftWeekInput = {
	today: number;
	/** First day of the programme: lifting days before it are neither missed nor planned. */
	startDay: number;
	/** The lifting weekdays of the week starting on `week` (Mon = 0). */
	weekdaysFor: (week: number) => readonly number[];
	/**
	 * Finished lifting sessions (any, with their local day). An extra workout (on top of the
	 * plan) doesn't take the day's planned session, but it is a workout done that day.
	 */
	done: readonly { day: number; id: string; title: string; extra?: boolean }[];
	/** Programme sessions not done yet, in order. */
	next: readonly { id: string; name: string }[];
};

export type LiftWeek = {
	week: number;
	days: LiftWeekDay[];
	today: LiftWeekDay;
	/** The next session to do and its day (today when it is due today). */
	next: { day: number; routineId: string; name: string } | null;
};

/** This week (Mon–Sun) and the next session, from the plan's lifting days. */
export function liftWeek(input: LiftWeekInput): LiftWeek {
	const { today } = input;
	const week = weekOf(today);
	const doneOn = (d: number) => input.done.filter((s) => s.day === d);
	// The day's planned session is done: an extra workout on top of the plan doesn't count.
	const taken = (d: number) => doneOn(d).some((s) => !s.extra);
	const liftOn = (d: number) =>
		input.weekdaysFor(weekOf(d)).includes(weekday(d));
	// The next sessions in order on the open lifting days from today (or the start) on.
	const planned = new Map<number, { id: string; name: string }>();
	let i = 0;
	for (
		let d = Math.max(today, input.startDay);
		d < today + 21 && i < input.next.length;
		d++
	)
		if (liftOn(d) && !taken(d)) planned.set(d, input.next[i++]);
	const lifting = (d: number) => liftOn(d) && d >= input.startDay;
	// Every workout this week beyond one per lifting day (on a day off, a second one on a
	// day, an extra) stands in for a lifting day that passed without one, earliest first: four
	// workouts in a week are four, whichever days they fell on.
	let cover = 0;
	for (let d = week; d < week + 7; d++)
		cover += Math.max(0, doneOn(d).length - (lifting(d) ? 1 : 0));
	const passed = (d: number) =>
		lifting(d) && d < today && doneOn(d).length === 0;
	const covered = new Set<number>();
	for (let d = week; d < week + 7 && cover > 0; d++)
		if (passed(d)) {
			covered.add(d);
			cover--;
		}
	const days = Array.from({ length: 7 }, (_, k): LiftWeekDay => {
		const day = week + k;
		const done = doneOn(day);
		// Only an extra workout on a lifting day still to come leaves its planned session due.
		if (done.length && (taken(day) || !planned.has(day)))
			return {
				day,
				status: "done",
				name: done.map((s) => s.title).join(" + "),
				sessionId: done.at(-1)?.id ?? null,
				routineId: null,
			};
		const p = planned.get(day);
		if (p)
			return {
				day,
				status: "planned",
				name: p.name,
				sessionId: null,
				routineId: p.id,
			};
		if (passed(day) && !covered.has(day))
			return {
				day,
				status: "missed",
				name: null,
				sessionId: null,
				routineId: null,
			};
		return {
			day,
			status: "rest",
			name: null,
			sessionId: null,
			routineId: null,
		};
	});
	const first = [...planned].sort((a, b) => a[0] - b[0])[0];
	return {
		week,
		days,
		today: days[today - week],
		next: first
			? { day: first[0], routineId: first[1].id, name: first[1].name }
			: null,
	};
}

/**
 * Move a lifting day: the session on `from` goes to `to` (a day without lifting), as a new
 * weekday pattern. Null when it isn't a move between a lifting day and a free day.
 */
export function moveLiftDay(
	weekdays: readonly number[],
	from: number,
	to: number,
): number[] | null {
	const a = weekday(from);
	const b = weekday(to);
	if (!weekdays.includes(a) || weekdays.includes(b)) return null;
	return [...weekdays.filter((d) => d !== a), b].sort((x, y) => x - y);
}

/**
 * His own weekday pattern fitted to a new number of days a week: his days stay where they can,
 * and the default pattern for the new count decides which go first and which come in.
 */
export function fitWeekdays(
	own: readonly number[],
	daysPerWeek: number,
): number[] {
	const def = defaultLiftWeekdays(daysPerWeek);
	const order = (x: number, y: number) =>
		Number(def.includes(y)) - Number(def.includes(x)) || x - y;
	const fill = [...def, 0, 1, 2, 3, 4, 5, 6].filter((d) => !own.includes(d));
	const days =
		own.length >= daysPerWeek
			? [...own].sort(order).slice(0, daysPerWeek)
			: [...own, ...new Set(fill)].slice(0, daysPerWeek);
	return days.sort((x, y) => x - y);
}

/**
 * Sessions planned and done in one calendar week (Mon–Sun) up to `today`: planned is the
 * lifting days of the week's schedule from the programme's start on, done every finished
 * workout in it. A programme week holds as many sessions as his days a week, but it doesn't
 * line up with the calendar once a session shifts, so it is never the count for a week.
 */
export function weekCount(input: {
	week: number;
	today: number;
	startDay: number;
	weekdays: readonly number[];
	doneDays: readonly number[];
}): { planned: number; done: number } {
	const { week } = input;
	let planned = 0;
	for (
		let d = Math.max(week, input.startDay);
		d <= Math.min(input.today, week + 6);
		d++
	)
		if (input.weekdays.includes(weekday(d))) planned++;
	const done = input.doneDays.filter(
		(d) => d >= week && d < week + 7 && d <= input.today,
	).length;
	return { planned, done };
}
