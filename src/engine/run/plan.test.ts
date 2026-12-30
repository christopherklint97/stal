import { describe, expect, test } from "bun:test";
import {
	capFor,
	FIRST_RUN_ALLOWANCE,
	HARD_CAP,
	SHORTEST_RUN_MIN,
} from "./caps.ts";
import { weekOf } from "./days.ts";
import {
	GOAL_ORDER,
	GOALS,
	HALF_DONE_MIN,
	LONG_SHARE_MAX,
	ladderMinutes,
	MIN_RUN_MIN,
	type PlanSettings,
	type RunEvent,
	replay,
	stepMinutes,
	timeline,
	WALK_RUN,
	weekRuns,
	weekTarget,
} from "./plan.ts";
import { scheduleWeek } from "./schedule.ts";
import { workoutName } from "./workout.ts";

// A Monday.
const START = weekOf(20_400);
const plan = (over: Partial<PlanSettings> = {}): PlanSettings => ({
	goal: "5k",
	startDay: START,
	startPhase: "walk_run",
	startStep: 0,
	raceDay: null,
	...over,
});
let n = 0;
const run = (day: number, over: Partial<RunEvent> = {}): RunEvent => ({
	id: `r${n++}`,
	day,
	minutes: ladderMinutes(0),
	km: null,
	rpe: 3,
	gate: "green",
	area: null,
	...over,
});

describe("walk-run ladder (02 §8.5)", () => {
	test("two green sessions move up one step; unchecked runs don't", () => {
		const s1 = replay({
			plan: plan(),
			runs: [run(START), run(START + 2)],
			today: START + 3,
		});
		expect(s1.step).toBe(1);
		const s2 = replay({
			plan: plan(),
			runs: [run(START, { gate: null }), run(START + 2, { gate: null })],
			today: START + 3,
		});
		expect(s2.step).toBe(0);
	});

	test("high session RPE holds the step", () => {
		const s = replay({
			plan: plan(),
			runs: [run(START, { rpe: 6 }), run(START + 2, { rpe: 5 })],
			today: START + 3,
		});
		expect(s.step).toBe(0);
	});

	test("red: three days off and back two steps", () => {
		const s = replay({
			plan: plan({ startStep: 5 }),
			runs: [run(START, { gate: "red", area: "knee" })],
			today: START + 1,
		});
		expect(s.step).toBe(3);
		expect(s.blockedUntil).toBe(START + 3);
		const w = weekRuns({
			plan: plan(),
			state: s,
			week: START,
			today: START + 1,
			runs: [],
			done: [],
		});
		// Runs this week wait for the rest to end; they aren't blocked for the whole week.
		expect(w.runs.every((r) => r.status === "planned")).toBe(true);
		const sched = scheduleWeek({
			week: START,
			today: START + 1,
			lifts: [],
			runs: w.runs.map((r) => ({
				key: r.key,
				type: r.type,
				minutes: r.minutes,
				day: r.day,
				done: false,
				blocked: false,
			})),
			consecutiveOk: false,
			from: START + 4,
		});
		expect(sched.runs.every((r) => r.day == null || r.day >= START + 4)).toBe(
			true,
		);
		expect(sched.runs.filter((r) => r.day != null).length).toBe(2);
		expect(sched.dropped.length).toBe(w.runs.length - 2);

		// Rest that reaches past the week blocks every run left in it.
		const late = replay({
			plan: plan({ startStep: 5 }),
			runs: [run(START + 5, { gate: "red", area: "knee" })],
			today: START + 5,
		});
		const lw = weekRuns({
			plan: plan(),
			state: late,
			week: START,
			today: START + 5,
			runs: [],
			done: [],
		});
		expect(lw.runs.every((r) => r.status === "blocked")).toBe(true);
	});

	test("amber: the step holds and the next run is cut by 30 %", () => {
		const s = replay({
			plan: plan({ startStep: 4 }),
			runs: [run(START), run(START + 2, { gate: "amber" })],
			today: START + 3,
		});
		expect(s.step).toBe(4);
		expect(s.stepGreen).toBe(0);
		const history = [{ id: "a", day: START, minutes: 60, km: null }];
		const w = weekRuns({
			plan: plan(),
			state: s,
			week: START,
			today: START + 3,
			runs: history,
			done: [],
		});
		const next = w.runs[0];
		expect(next.minutes).toBeLessThanOrEqual(
			Math.round(ladderMinutes(4) * 0.7),
		);
		expect(next.reasons.map((r) => r.code)).toContain("amber_cut");
		expect(next.cadenceCue).toBe(true);
		// Only the next run is cut.
		expect(w.runs[1].reasons.map((r) => r.code)).not.toContain("amber_cut");
	});

	test("the last step moves to continuous running", () => {
		const s = replay({
			plan: plan({ startStep: WALK_RUN.length - 1 }),
			runs: [run(START), run(START + 2)],
			today: START + 3,
		});
		expect(s.phase).toBe("continuous");
		expect(s.base).toBe(3 * ladderMinutes(WALK_RUN.length - 1));
	});

	test("a 30-day gap drops back into the ladder", () => {
		const s = replay({
			plan: plan({ startPhase: "continuous" }),
			runs: [run(START, { minutes: 40 })],
			today: START + 40,
		});
		expect(s.phase).toBe("walk_run");
		expect(s.step).toBe(WALK_RUN.length - 1 - 4);
	});
});

describe("continuous weeks (02 §8.5 plan_next_week)", () => {
	const cont = plan({ startPhase: "continuous", goal: "10k" });
	const weekOfRuns = (
		week: number,
		minutes: number,
		gate: RunEvent["gate"] = "green",
	) => [
		run(week, { minutes, gate }),
		run(week + 2, { minutes, gate }),
		run(week + 5, { minutes, gate }),
	];

	test("a green, completed week builds; a missed week holds", () => {
		const green = replay({
			plan: cont,
			runs: weekOfRuns(START, 40),
			today: START + 7,
		});
		expect(green.base).toBe(Math.round(120 + 12));
		const missed = replay({
			plan: cont,
			runs: [run(START, { minutes: 40 })],
			today: START + 7,
		});
		expect(missed.base).toBe(120);
	});

	test("an amber week holds; a leg-set raise week holds", () => {
		const amber = replay({
			plan: cont,
			runs: [
				...weekOfRuns(START, 40).slice(0, 2),
				run(START + 5, { minutes: 40, gate: "amber" }),
			],
			today: START + 7,
		});
		expect(amber.base).toBe(120);
		const legs = replay({
			plan: cont,
			runs: weekOfRuns(START, 40),
			today: START + 7,
			legRaiseWeeks: [START],
		});
		expect(legs.base).toBe(120);
	});

	test("red in continuous running halves the weekly time", () => {
		const s = replay({
			plan: cont,
			runs: [run(START, { minutes: 40, gate: "red" })],
			today: START + 1,
		});
		expect(s.base).toBe(60);
	});

	test("every 4th week steps back to 75 %", () => {
		const s = replay({ plan: cont, runs: [], today: START });
		s.buildWeeks = 3;
		expect(weekTarget(s, cont, START).codes).toContain("step_back");
	});

	test("easy running only until 8 weeks; 80/20 holds after quality starts", () => {
		const s = replay({ plan: cont, runs: [], today: START });
		s.base = 200;
		s.buildWeeks = 4;
		expect(
			weekTarget(s, cont, START).runs.every((r) => r.hardMinutes === 0),
		).toBe(true);
		s.buildWeeks = 13;
		const t = weekTarget(s, cont, START);
		expect(t.runs.some((r) => r.type === "quality")).toBe(true);
		const hard = t.runs.reduce((m, r) => m + r.hardMinutes, 0);
		expect(hard / t.total).toBeLessThanOrEqual(0.2);
	});

	test("the marathon long run never passes 3 hours", () => {
		const s = replay({
			plan: plan({ startPhase: "continuous", goal: "marathon" }),
			runs: [],
			today: START,
		});
		s.base = 600;
		s.buildWeeks = 30;
		const t = weekTarget(s, plan({ goal: "marathon" }), START);
		expect(t.runs.find((r) => r.type === "long")?.minutes).toBeLessThanOrEqual(
			180,
		);
	});

	test("the long run is at most 35 % of the week's running, half and marathon too", () => {
		for (const goal of ["10k", "half", "marathon"] as const) {
			const p = plan({ startPhase: "continuous", goal });
			for (const base of [60, 120, 200, GOALS[goal].peakWeekMin]) {
				for (const buildWeeks of [2, 12, 30]) {
					const s = replay({ plan: p, runs: [], today: START });
					s.base = base;
					s.buildWeeks = buildWeeks;
					const t = weekTarget(s, p, START);
					const long = t.runs.find((r) => r.type === "long")?.minutes ?? 0;
					const sum = t.runs.reduce((m, r) => m + r.minutes, 0);
					expect(long).toBeLessThanOrEqual(
						Math.max(MIN_RUN_MIN, LONG_SHARE_MAX * t.total),
					);
					expect(long / sum).toBeLessThanOrEqual(LONG_SHARE_MAX + 1e-9);
				}
			}
		}
		// At peak volume the half's long run (~104 min) still counts as a half done, so the
		// marathon unlocks and both timelines finish.
		const p = plan({ startPhase: "continuous", goal: "half" });
		const s = replay({ plan: p, runs: [], today: START });
		s.base = GOALS.half.peakWeekMin;
		s.buildWeeks = 30;
		const peakLong = weekTarget(s, p, START).runs.find(
			(r) => r.type === "long",
		);
		expect(peakLong?.minutes).toBeGreaterThanOrEqual(HALF_DONE_MIN);
		for (const goal of ["half", "marathon"] as const) {
			const q = plan({ startPhase: "continuous", goal });
			const tl = timeline(
				q,
				replay({ plan: q, runs: [], today: START }),
				START,
			);
			expect(tl.projectedWeeks).toBeLessThan(100);
		}
	});

	test("the share cap doesn't beat the single-run cap: +8 % still governs", () => {
		const p = plan({ startPhase: "continuous", goal: "marathon" });
		const s = replay({ plan: p, runs: [], today: START });
		s.base = GOALS.marathon.peakWeekMin;
		s.buildWeeks = 30;
		// Longest run in the last 30 days: 60 min, so no run may pass 64.8 min.
		const history = [{ id: "h", day: START - 3, minutes: 60, km: null }];
		const w = weekRuns({
			plan: p,
			state: s,
			week: START,
			today: START,
			runs: history,
			done: [],
		});
		const long = w.runs.find((r) => r.type === "long");
		expect(long?.minutes).toBeLessThanOrEqual(64);
		expect(long?.reasons.map((r) => r.code)).toContain("spike_cap");
	});

	test("marathon taper is three weeks", () => {
		expect(GOALS.marathon.taper.length).toBe(3);
		const race = START + 7 * 70;
		const p = plan({
			goal: "marathon",
			startPhase: "continuous",
			raceDay: race,
		});
		const s = replay({ plan: p, runs: [], today: START });
		s.base = 400;
		expect(weekTarget(s, p, weekOf(race) - 21).codes).not.toContain("taper");
		expect(weekTarget(s, p, weekOf(race) - 14).codes).toContain("taper");
		expect(weekTarget(s, p, weekOf(race)).total).toBeLessThan(
			weekTarget(s, p, weekOf(race) - 14).total,
		);
	});
});

describe("caps on planned runs", () => {
	test("no plan path exceeds the single-run cap, overrides included", () => {
		const p = plan({ startPhase: "continuous", goal: "half" });
		const s = replay({ plan: p, runs: [], today: START });
		s.base = 300;
		s.buildWeeks = 6;
		const history = [{ id: "x", day: START - 3, minutes: 45, km: 7 }];
		const w = weekRuns({
			plan: p,
			state: s,
			week: START,
			today: START,
			runs: history,
			done: [],
			overrides: { [`${START}:3`]: { type: "long" } },
			pace: 6.5,
		});
		const cap = capFor(history, START);
		for (const r of w.runs) {
			expect(r.minutes).toBeLessThanOrEqual(cap.maxMinutes);
			expect(r.minutes / 6.5).toBeLessThanOrEqual(cap.maxKm + 0.01);
		}
		expect(
			w.runs.some((r) => r.reasons.some((x) => x.code === "spike_cap")),
		).toBe(true);
	});

	test("first run with no history: the first-run allowance", () => {
		const p = plan({ startPhase: "continuous" });
		const s = replay({ plan: p, runs: [], today: START });
		const w = weekRuns({
			plan: p,
			state: s,
			week: START,
			today: START,
			runs: [],
			done: [],
		});
		for (const r of w.runs) expect(r.minutes).toBeLessThanOrEqual(30);
		expect(w.runs[0].reasons.map((x) => x.code)).toContain("first_run");
	});

	test("walk-run sessions are trimmed by whole reps, and steps add up", () => {
		const p = plan({ startStep: 6 });
		const s = replay({ plan: p, runs: [], today: START });
		const w = weekRuns({
			plan: p,
			state: s,
			week: START,
			today: START,
			runs: [{ id: "x", day: START - 2, minutes: 25, km: null }],
			done: [],
		});
		const r = w.runs[0];
		expect(r.minutes).toBeLessThanOrEqual(27);
		expect(stepMinutes(r.steps)).toBeCloseTo(r.minutes, 0);
	});

	test("done runs are shown as done and never planned twice", () => {
		const p = plan();
		const s = replay({ plan: p, runs: [], today: START });
		const w = weekRuns({
			plan: p,
			state: s,
			week: START,
			today: START + 2,
			runs: [],
			done: [{ id: "d", day: START, minutes: 28, km: null }],
		});
		expect(w.runs.length).toBe(3);
		expect(w.runs.filter((r) => r.status === "done").length).toBe(1);
	});
});

describe("timeline (02 §5)", () => {
	test("never earlier than the research minimum, from the start", () => {
		for (const goal of ["5k", "10k", "half", "marathon"] as const) {
			const p = plan({ goal });
			const s = replay({ plan: p, runs: [], today: START });
			const t = timeline(p, s, START);
			expect(t.earliestWeeks).toBeGreaterThanOrEqual(GOALS[goal].minWeeks);
			expect(t.researchWeeks).toEqual([
				GOALS[goal].minWeeks,
				GOALS[goal].maxWeeks,
			]);
		}
	});

	test("5K from walk-run: 9–16 weeks, race no earlier than 16", () => {
		const p = plan({ goal: "5k" });
		const s = replay({ plan: p, runs: [], today: START });
		const t = timeline(p, s, START);
		expect(t.earliestWeeks).toBeGreaterThanOrEqual(9);
		expect(t.earliestWeeks).toBeLessThanOrEqual(16);
		expect(t.raceEarliestDay).toBeGreaterThanOrEqual(START + 16 * 7);
	});

	test("a race date before the realistic minimum is flagged", () => {
		const p = plan({ goal: "half", raceDay: START + 20 * 7 });
		const s = replay({ plan: p, runs: [], today: START });
		expect(timeline(p, s, START).raceOk).toBe(false);
		const later = plan({ goal: "half", raceDay: START + 60 * 7 });
		expect(timeline(later, s, START).raceOk).toBe(true);
	});
});

describe("the single-run limit (02 §4.3)", () => {
	const week = (startStep: number, runs: RunEvent[], today: number) => {
		const p = plan({ startStep });
		return weekRuns({
			plan: p,
			state: replay({ plan: p, runs, today }),
			week: weekOf(today),
			today,
			runs,
			done: [],
		}).runs;
	};

	test("a first run at the last ladder step goes down to the step that fits", () => {
		const [first] = week(WALK_RUN.length - 1, [], START);
		// 30 min of running (40 in all) → 20 min (30 in all), the first-run allowance.
		expect(first.minutes).toBe(30);
		expect(stepMinutes(first.steps)).toBe(30);
		expect(first.steps).toContainEqual({ kind: "run", seconds: 20 * 60 });
		expect(first.reasons.map((r) => r.code)).toContain("first_run");
	});

	test("under one repeat of the first step, the session is just shorter", () => {
		const [next] = week(0, [run(START - 2, { minutes: 10 })], START);
		expect(next.minutes).toBe(10);
		expect(stepMinutes(next.steps)).toBeCloseTo(10, 6);
	});

	test("an unmeasured distance and an activity too short to be a run set no limit", () => {
		const left = (runs: RunEvent[]) =>
			weekRuns({
				plan: plan(),
				state: replay({ plan: plan(), runs: [], today: START + 2 }),
				week: START,
				today: START + 2,
				runs,
				done: runs.filter((r) => r.day >= START),
				pace: 8,
			})
				.runs.filter((r) => r.status === "planned")
				.map((r) => r.minutes);
		// A treadmill run without distance last week, a run outside today.
		const full = ladderMinutes(0);
		for (const km of [0, 0.05, null])
			expect(
				left([
					run(START - 3, { minutes: 28, km }),
					run(START + 2, { minutes: 28, km: 3.5 }),
				]),
			).toEqual([full, full]);
		// A watch started by mistake: like no run at all.
		expect(left([run(START - 3, { minutes: 0.67 })])).toEqual(left([]));
	});

	test("the watch workout is named by the step it was cut to", () => {
		const [first] = week(WALK_RUN.length - 1, [], START);
		expect(workoutName(first)).toBe(`Walk-run ${WALK_RUN.length - 1}`);
		expect(workoutName(week(3, [], START)[0])).toBe("Walk-run 4");
	});

	test("every planned run is a real session of at most 110 % of the longest in 30 days", () => {
		let seed = 11;
		const rnd = () => {
			seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
			return seed / 2_147_483_648;
		};
		let checked = 0;
		const over: string[] = [];
		const empty: string[] = [];
		for (let sim = 0; sim < 180; sim++) {
			const p = plan({
				goal: GOAL_ORDER[sim % GOAL_ORDER.length],
				startPhase: sim % 4 === 3 ? "continuous" : "walk_run",
				startStep: sim % WALK_RUN.length,
			});
			const pace = sim % 2 ? 7 : null;
			const runs: RunEvent[] = [];
			for (let w = 0; w < (sim % 3 ? 14 : 34); w++) {
				if (rnd() < 0.12) continue;
				// Now and then a break of more than 30 days.
				if (rnd() < 0.03) w += 5;
				for (const offset of [0, 2, 4, 6]) {
					const today = START + w * 7 + offset;
					const planned = weekRuns({
						plan: p,
						state: replay({ plan: p, runs, today }),
						week: START + w * 7,
						today,
						runs,
						done: runs.filter((r) => r.day >= START + w * 7),
						pace,
						painFlag: rnd() < 0.05 ? "amber" : null,
						readinessLow: rnd() < 0.1,
						liftDeload: rnd() < 0.1,
						overrides:
							rnd() < 0.1
								? { [`${START + w * 7}:2`]: { minutes: 5 + rnd() * 30 } }
								: undefined,
					}).runs.filter((r) => r.status === "planned");
					const longest = capFor(runs, today).reference?.minutes;
					const limit =
						longest == null ? FIRST_RUN_ALLOWANCE.minutes : longest * HARD_CAP;
					for (const r of planned) {
						checked++;
						if (
							r.minutes < SHORTEST_RUN_MIN ||
							r.steps.length === 0 ||
							r.steps.some((st) =>
								st.kind === "repeat" ? st.times < 1 : st.seconds <= 0,
							)
						)
							empty.push(`sim ${sim} day ${today - START}: ${r.minutes} min`);
						if (Math.max(r.minutes, stepMinutes(r.steps)) > limit + 0.02)
							over.push(
								`sim ${sim} day ${today - START}: ${r.type} ${r.minutes} (${stepMinutes(r.steps)}) > ${limit}`,
							);
					}
					// Now and then the watch is started by mistake.
					if (rnd() < 0.05)
						runs.push(run(today, { minutes: rnd() * 9, gate: null }));
					const next = planned[0];
					if (!next || rnd() < 0.1) continue;
					const g = rnd();
					// Sometimes cut short on the day.
					const minutes = next.minutes * (rnd() < 0.1 ? 0.6 : 1);
					runs.push(
						run(today, {
							minutes,
							// Now and then on a treadmill, with no distance.
							km: rnd() < 0.15 ? 0 : pace && minutes / pace,
							gate: g < 0.85 ? "green" : g < 0.95 ? "amber" : "red",
							area: "knee",
						}),
					);
				}
			}
		}
		expect(checked).toBeGreaterThan(10_000);
		expect(over).toEqual([]);
		expect(empty).toEqual([]);
	});
});
