import { describe, expect, test } from "bun:test";
import { DAY_MS, dayOf, isoOf } from "./run/days.ts";
import {
	highestSoFar,
	INSIGHT_UNDER_WEEKS,
	insights,
	type LiftPoint,
	liftChange,
	periodRange,
	rangeBefore,
	spanSize,
	topSet,
	type WeekFacts,
	weekBests,
	weekSpans,
	weekStreak,
} from "./stats.ts";

const iso = (r: { from: number; to: number } | null) =>
	r && [isoOf(r.from), isoOf(r.to)];

describe("periods", () => {
	const wed = dayOf("2026-12-23");
	test("whole calendar weeks up to today, not before the first workout's week", () => {
		expect(iso(periodRange("4w", wed, dayOf("2026-01-01")))).toEqual([
			"2026-11-30",
			"2026-12-23",
		]);
		expect(iso(periodRange("1y", wed, dayOf("2026-12-02")))).toEqual([
			"2026-11-30",
			"2026-12-23",
		]);
	});
	test("the period before ends on the same weekday", () => {
		expect(iso(rangeBefore("4w", wed, dayOf("2026-01-01")))).toEqual([
			"2026-11-02",
			"2026-11-25",
		]);
	});
	test("none for all, or when training started inside it", () => {
		expect(rangeBefore("all", wed, 0)).toBeNull();
		expect(rangeBefore("4w", wed, dayOf("2026-11-02"))).not.toBeNull();
		expect(rangeBefore("4w", wed, dayOf("2026-11-03"))).toBeNull();
	});
	test("over New Year", () => {
		const day = dayOf("2027-01-01");
		expect(iso(periodRange("4w", day, 0))).toEqual([
			"2026-12-07",
			"2027-01-01",
		]);
		expect(iso(rangeBefore("4w", day, 0))).toEqual([
			"2026-11-09",
			"2026-12-04",
		]);
	});
});

test("weeks in a row: the current week helps, but never breaks it", () => {
	const mon = dayOf("2026-12-21");
	const past = [mon - 7, mon - 14, mon - 28];
	expect(weekStreak(new Set(past), mon + 2)).toBe(2);
	expect(weekStreak(new Set([...past, mon]), mon + 2)).toBe(3);
	expect(weekStreak(new Set([mon - 14]), mon + 2)).toBe(0);
	expect(weekStreak(new Set(), mon)).toBe(0);
});

const points = (values: number[], light = 0, gap = 7): LiftPoint[] =>
	values.map((e1rm, i) => ({ at: i * gap * DAY_MS, e1rm, light: i < light }));

describe("change of a lift", () => {
	test("says how many more workouts it needs", () => {
		expect(liftChange(points([100, 101]))).toEqual({
			status: "workouts",
			more: 2,
		});
		expect(liftChange([])).toEqual({ status: "workouts", more: 4 });
	});
	test("light weeks don't count towards it", () => {
		expect(liftChange(points([60, 70, 80, 100, 101], 3))).toEqual({
			status: "workouts",
			more: 2,
		});
	});
	test("workouts packed into a few days are too close", () => {
		expect(liftChange(points([100, 101, 102, 103], 0, 2))).toEqual({
			status: "weeks",
		});
	});
	test("median of the last three against the first three", () => {
		// One odd workout at either end doesn't move it.
		const c = liftChange(points([100, 80, 100, 102, 105, 130, 105]));
		expect(c).toEqual({ status: "ok", kg: 5, pct: 5, weeks: 6 });
	});
});

test("highest so far: the first value is the baseline", () => {
	expect(highestSoFar([100, 100, null, 102.5, 101, 105])).toEqual([
		false,
		false,
		false,
		true,
		false,
		true,
	]);
});

test("the best set of a lift, of bodyweight work and of a hold", () => {
	const lift = { timed: false, bodyweight: false };
	const s = (weightKg: number | null, reps: number, more = {}) => ({
		weightKg,
		reps,
		...more,
	});
	const heavy = s(100, 5);
	expect(
		topSet([s(120, 5, { setType: "warmup" }), s(80, 5), heavy], lift),
	).toBe(heavy);
	const many = s(null, 12);
	expect(topSet([s(null, 10), many], { timed: false, bodyweight: true })).toBe(
		many,
	);
	const added = s(10, 5);
	expect(topSet([many, added], { timed: false, bodyweight: true })).toBe(added);
	const long = { weightKg: null, reps: null, seconds: 45 };
	expect(
		topSet([{ ...long, seconds: 30 }, long], {
			timed: true,
			bodyweight: false,
		}),
	).toBe(long);
	expect(topSet([], lift)).toBeNull();
});

describe("weeks on a chart", () => {
	const mon = 4 + 7 * 100;
	const week = (i: number, more = {}) => ({
		week: mon + i * 7,
		workouts: 4,
		planned: 4,
		light: null,
		groups: { back: 10 },
		targets: { back: 12 },
		sets: 60,
		kg: 9000,
		...more,
	});
	test("one bar a week keeps the numbers, the unfinished one marked", () => {
		const now = mon + 14;
		const spans = weekSpans(
			[week(0, { light: "deload" }), week(1), week(2, { sets: 20 })],
			now,
			1,
		);
		expect(spans.map((s) => [s.sets, s.open, s.light])).toEqual([
			[60, false, "deload"],
			[60, false, null],
			[20, true, null],
		]);
	});
	test("averages leave the unfinished week out, and weeks without a plan", () => {
		const list = Array.from({ length: 9 }, (_, i) =>
			week(i, i === 8 ? { sets: 0 } : i < 2 ? { planned: null } : {}),
		);
		const spans = weekSpans(list, mon + 56, 4);
		expect(spans.map((s) => [s.from, s.weeks, s.sets, s.planned])).toEqual([
			[mon, 4, 60, 4],
			[mon + 28, 4, 60, 4],
		]);
	});
	test("few enough bars, in blocks of four weeks", () => {
		expect([13, 53, 54, 260, 600].map((n) => spanSize(n, 53))).toEqual([
			1, 1, 4, 8, 12,
		]);
	});
	test("years of points: the best of each week", () => {
		const pts = Array.from({ length: 30 }, (_, i) => ({
			at: i * DAY_MS,
			v: i % 7,
		}));
		expect(weekBests(pts, (p) => p.v, 30)).toHaveLength(30);
		const few = weekBests(pts, (p) => p.v, 10);
		expect(few.length).toBeLessThan(7);
		expect(Math.max(...few.map((p) => p.v))).toBe(6);
	});
});

describe("insights", () => {
	const now = 200 * 7 - 3; // a Monday
	const week = (ago: number, more: Partial<WeekFacts> = {}): WeekFacts => ({
		week: now - ago * 7,
		workouts: 3,
		planned: 4,
		light: null,
		groups: { back: 5, chest: 10 },
		targets: { back: 12, chest: 10 },
		...more,
	});
	const base = { thisWeek: now, lifts: [], streak: 0 };
	const under = (weeks: WeekFacts[], skip?: () => boolean) =>
		insights({ ...base, weeks, skip }).filter((i) => i.kind === "under_target");

	test("under target only after three finished ordinary weeks in a row", () => {
		expect(INSIGHT_UNDER_WEEKS).toBe(3);
		expect(under([week(2), week(1)])).toEqual([]);
		expect(under([week(3), week(2), week(1)])).toEqual([
			{ kind: "under_target", group: "back", weeks: 3 },
		]);
		// This unfinished week is no evidence.
		expect(under([week(2), week(1), week(0)])).toEqual([]);
		// Planned light, no training, or no plan: not a miss.
		for (const w of [
			{ light: "deload" as const },
			{ workouts: 0 },
			{ targets: null },
		])
			expect(under([week(3), week(2), week(1, w)])).toEqual([]);
		// A pain note on the area.
		expect(under([week(3), week(2), week(1)], () => true)).toEqual([]);
	});

	test("a lift up needs a real rise", () => {
		const lift = (kg: number, pct: number) => ({
			exerciseId: "x",
			name: "Bench",
			change: { status: "ok" as const, kg, pct, weeks: 6 },
		});
		const of = (l: ReturnType<typeof lift>) =>
			insights({ ...base, weeks: [], lifts: [l] });
		expect(of(lift(5, 5))).toEqual([
			{ kind: "lift_up", exerciseId: "x", name: "Bench", kg: 5, weeks: 6 },
		]);
		expect(of(lift(2, 5))).toEqual([]);
		expect(of(lift(3, 1))).toEqual([]);
		expect(of(lift(-10, -10))).toEqual([]);
	});

	test("plan met beats the streak; neither from thin data", () => {
		const met = (ago: number) =>
			week(ago, { workouts: 4, targets: null, groups: {} });
		expect(
			insights({ ...base, streak: 5, weeks: [met(2), met(1), week(0)] }),
		).toEqual([{ kind: "plan_met", weeks: 2 }]);
		expect(insights({ ...base, streak: 5, weeks: [met(1)] })).toEqual([
			{ kind: "streak", weeks: 5 },
		]);
		expect(insights({ ...base, streak: 2, weeks: [met(1)] })).toEqual([]);
	});
});
