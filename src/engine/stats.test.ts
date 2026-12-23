import { describe, expect, test } from "bun:test";
import { dayOf, isoOf } from "./run/days.ts";
import {
	INSIGHT_UNDER_WEEKS,
	insights,
	type LiftPoint,
	liftTrend,
	periodRange,
	planMetRun,
	plannedDone,
	rangeBefore,
	spanSize,
	topSet,
	type WeekFacts,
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

describe("progress of a lift", () => {
	const MON = dayOf("2026-01-05");
	/** One value per workout, `perWeek` workouts a week from a Monday on. */
	const lift = (
		values: number[],
		perWeek = 1,
		more: (i: number) => Partial<LiftPoint> = () => ({}),
	): LiftPoint[] =>
		values.map((value, i) => ({
			day: MON + Math.floor(i / perWeek) * 7 + (i % perWeek) * 3,
			value,
			light: false,
			...more(i),
		}));
	const ok = (by: number, weeks: number, base = 100) => ({
		status: "ok" as const,
		by,
		pct: (by / base) * 100,
		weeks,
	});

	test("the same weeks over and over are no change, at any length", () => {
		// A heavy and a light day a week, as every generated programme has for bench and squat,
		// starting and ending on either; then heavy and light weeks in turn, and three kinds.
		for (const n of [12, 13, 14, 15, 16, 25, 40, 105])
			for (const [cycle, perWeek] of [
				[[79.2, 87.5], 2],
				[[87.5, 79.2], 2],
				[[87.5, 79.2], 1],
				[[80, 90, 100], 1],
				[[80, 90, 100], 2],
			] as const) {
				const { levels, change } = liftTrend(
					lift(
						Array.from({ length: n }, (_, i) => cycle[i % cycle.length]),
						perWeek,
					),
				);
				expect(change).toMatchObject({ status: "ok", by: 0 });
				// Nor does the line wobble between the days.
				const counted = levels.filter((l) => l.counted).map((l) => l.value);
				expect(new Set(counted).size).toBe(1);
			}
	});

	test("where the lift is now is the best of three weeks, not the latest workout", () => {
		const { levels } = liftTrend(lift([39, 41, 30.8, 40, 41, 30.8], 2));
		expect(levels.map((l) => l.value)).toEqual([41, 41, 41]);
		expect(levels.at(-1)).toMatchObject({ day: MON + 17, from: MON + 3 });
	});

	test("the change is the two ends of the line, from workouts three weeks apart", () => {
		const rising = lift([100, 101, 102, 103, 104, 105, 106]);
		const { levels, change } = liftTrend(rising);
		expect(levels.map((l) => l.counted)).toEqual([
			false,
			false,
			true,
			true,
			true,
			true,
			true,
		]);
		expect(change).toEqual(ok(4, 4, 102));
		// A real drop shows once the better weeks are out of view.
		const down = liftTrend(lift([100, 100, 100, 90, 90, 90])).change;
		expect(down).toEqual(ok(-10, 3));
	});

	test("says how many more ordinary weeks it needs", () => {
		const more = (n: number) =>
			liftTrend(lift(Array.from({ length: n }, () => 100))).change;
		expect(liftTrend([])).toEqual({
			levels: [],
			change: { status: "weeks", more: 6 },
		});
		expect([1, 2, 3, 4, 5].map((n) => more(n))).toEqual(
			[5, 4, 3, 2, 1].map((n) => ({ status: "weeks", more: n })),
		);
		expect(more(6)).toEqual(ok(0, 3));
		// Four workouts in two weeks are still two weeks.
		expect(
			liftTrend(
				lift(
					Array.from({ length: 4 }, () => 100),
					2,
				),
			).change,
		).toEqual({ status: "weeks", more: 4 });
	});

	test("light weeks: shown, never counted", () => {
		const ramp = liftTrend(
			lift([60, 70, 80, 100, 101], 1, (i) => ({ light: i < 3 })),
		);
		expect(ramp.levels.map((l) => l.value)).toEqual([60, 70, 80, 100, 101]);
		expect(ramp.levels.some((l) => l.counted)).toBe(false);
		expect(ramp.change).toEqual({ status: "weeks", more: 4 });
		// The ramp-in ended on a heavy day, four days before a light day of the first ordinary
		// week: the level is still what was lifted then.
		const turn = liftTrend(
			lift([28, 38, 29, 40, 32, 41, 31], 2, (i) => ({ light: i < 6 })),
		);
		expect(turn.levels.map((l) => l.value)).toEqual([38, 40, 41, 41]);
		expect(turn.change).toEqual({ status: "weeks", more: 5 });
		// A deload doesn't dip the line or the change.
		const deload = liftTrend(
			lift([100, 100, 100, 102, 102, 102, 70], 1, (i) => ({ light: i === 6 })),
		);
		expect(deload.levels.at(-1)).toMatchObject({ value: 102, counted: true });
		expect(deload.change).toEqual(ok(2, 4));
	});

	test("starting to rate effort is not a rise, nor is stopping a drop", () => {
		// 80 kg × 5: 93.3 kg unrated, 101.3 with 3 in reserve.
		const switched = (from: number, to: number, n: number, m: number) =>
			liftTrend(
				lift(
					Array.from({ length: n + m }, (_, i) => (i < n ? from : to)),
					1,
					(i) => ({ rated: i < n ? from > to : to > from }),
				),
			).change;
		for (const n of [4, 8, 20]) {
			for (const m of [1, 2, 3, 4, 5]) {
				expect(switched(93.3, 101.3, n, m)).toEqual({
					status: "weeks",
					more: 6 - m,
				});
				const stopped = switched(101.3, 93.3, n, m);
				if (stopped.status === "ok") expect(stopped.by).toBe(0);
			}
			expect(switched(93.3, 101.3, n, 6)).toMatchObject(ok(0, 3));
			expect(switched(101.3, 93.3, n, 6)).toMatchObject(ok(0, 3));
		}
		// Someone who rates now and then still gets a trend.
		expect(
			liftTrend(
				lift(
					Array.from({ length: 9 }, () => 100),
					1,
					(i) => ({ rated: i % 3 === 0 }),
				),
			).change,
		).toEqual(ok(0, 6));
	});

	test("after a break it counts again from the third week", () => {
		const weeks = [0, 1, 2, 3, 4, 5, 20, 21, 22];
		const pts = (n: number) =>
			weeks.slice(0, n).map((w, i) => ({
				day: MON + w * 7,
				value: i < 6 ? 100 : 95,
				light: false,
			}));
		expect(liftTrend(pts(7)).change).toEqual({ status: "weeks", more: 2 });
		expect(liftTrend(pts(9)).change).toEqual(ok(-5, 20));
		// Back in a ramp-in: nothing to compare yet.
		const ramp = [...pts(6), { day: MON + 140, value: 70, light: true }];
		expect(liftTrend(ramp).change).toEqual({ status: "weeks", more: 3 });
	});

	test("a shorter period starts from the level just before it", () => {
		const pts = lift(Array.from({ length: 30 }, (_, i) => 100 + i));
		const from = MON + 26 * 7;
		const { levels, change } = liftTrend(pts, from);
		expect(levels.map((l) => l.value)).toEqual([125, 126, 127, 128, 129]);
		expect(change).toEqual(ok(4, 4, 125));
		// The same numbers as in the whole history.
		const whole = liftTrend(pts).levels.slice(-5);
		expect(levels).toEqual(whole);
		// Nothing just before it: from the first level inside.
		const late = pts.filter((p) => p.day < MON + 70 || p.day >= from - 14);
		expect(liftTrend(late, from).change).toEqual(ok(3, 3, 126));
	});

	test("highest so far: the first level is the baseline", () => {
		const { levels } = liftTrend(lift([100, 99, 102, 101, 95, 94, 103]));
		expect(levels.map((l) => l.high)).toEqual([
			false,
			false,
			true,
			false,
			false,
			false,
			true,
		]);
	});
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
	// More than 12 reps to failure gives no estimate, but it is no weaker set for that.
	const many10 = s(80, 10, { rir: 3 });
	expect(topSet([s(60, 8, { rir: 2 }), many10], lift)).toBe(many10);
	expect(topSet([many10, s(80, 9, { rir: 2 })], lift)).toBe(many10);
	const top = s(100, 8, { rir: 2 });
	expect(topSet([many10, top], lift)).toBe(top);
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
		plannedDone: 4,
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
	test("done is the plan's workouts, or every one in a week without a plan", () => {
		const list = [
			week(0, { planned: null, plannedDone: 0, workouts: 3 }),
			week(1, { plannedDone: 2 }),
		];
		expect(
			weekSpans(list, mon + 70, 1).map((s) => [s.done, s.workouts]),
		).toEqual([
			[3, 3],
			[2, 4],
		]);
	});
});

test("planned workouts done: not extras, own or empty ones, and each once", () => {
	const w = (session: string | null, extra = false, sets = 10) => ({
		session,
		extra,
		sets,
	});
	expect(plannedDone([w("a"), w("b"), w(null), w("c", true)])).toBe(2);
	expect(plannedDone([w("a"), w("a"), w("b", false, 0)])).toBe(1);
	expect(plannedDone([])).toBe(0);
});

describe("insights", () => {
	const now = 200 * 7 - 3; // a Monday
	const week = (ago: number, more: Partial<WeekFacts> = {}): WeekFacts => ({
		week: now - ago * 7,
		workouts: 3,
		planned: 4,
		plannedDone: 3,
		light: null,
		groups: { back: 5, chest: 10 },
		targets: { back: 12, chest: 10 },
		...more,
	});
	const base = {
		thisWeek: now,
		lifts: [],
		streak: 0,
		planMet: 0,
		cropped: false,
	};
	const under = (weeks: WeekFacts[], skip?: () => boolean) =>
		insights({ ...base, weeks, skip }).filter((i) => i.kind === "under_target");

	test("under target only after three finished ordinary weeks in a row", () => {
		expect(INSIGHT_UNDER_WEEKS).toBe(3);
		expect(under([week(2), week(1)])).toEqual([]);
		expect(under([week(3), week(2), week(1)])).toEqual([
			{ kind: "under_target", group: "back", weeks: 3, atLeast: false },
		]);
		// It may go back further than the period shows.
		const shown = [week(3), week(2), week(1), week(0)];
		expect(insights({ ...base, weeks: shown, cropped: true })).toMatchObject([
			{ weeks: 3, atLeast: true },
		]);
		expect(
			insights({
				...base,
				weeks: [week(4, { workouts: 0 }), ...shown],
				cropped: true,
			}),
		).toMatchObject([{ weeks: 3, atLeast: false }]);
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
		const lift = (by: number, pct: number) => ({
			exerciseId: "x",
			name: "Bench",
			change: { status: "ok" as const, by, pct, weeks: 6 },
		});
		const of = (l: ReturnType<typeof lift>) =>
			insights({ ...base, weeks: [], lifts: [l] });
		expect(of(lift(5, 5))).toEqual([
			{ kind: "lift_up", exerciseId: "x", name: "Bench", kg: 5, weeks: 6 },
		]);
		expect(of(lift(2, 5))).toEqual([]);
		expect(of(lift(3, 4))).toEqual([]);
		expect(of(lift(-10, -10))).toEqual([]);
	});

	test("plan met beats the streak; neither from thin data", () => {
		const say = (planMet: number, streak: number) =>
			insights({ ...base, weeks: [], planMet, streak });
		expect(say(2, 5)).toEqual([{ kind: "plan_met", weeks: 2 }]);
		expect(say(1, 5)).toEqual([{ kind: "streak", weeks: 5 }]);
		expect(say(1, 2)).toEqual([]);
	});

	test("the plan is met by its own workouts, week after week", () => {
		const met = (planned: number | null, done: number) => ({
			planned,
			plannedDone: done,
		});
		expect(planMetRun([met(4, 2), met(4, 4), met(3, 4)])).toBe(2);
		expect(planMetRun([met(4, 4), met(4, 3)])).toBe(0);
		expect(planMetRun([met(null, 4)])).toBe(0);
		expect(planMetRun([met(0, 0)])).toBe(0);
	});
});
