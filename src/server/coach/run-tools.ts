// Coach tools for running: summaries of runs, the run plan, pain check-ins and the watch's
// health metrics, plus drafts to move a run, change the goal or change a run's type. Drafts go
// through the same validator as the plan (engine/run/validate-run.ts).
import { isoOf } from "#/engine/run/days.ts";
import type { PlannedRun } from "#/engine/run/plan.ts";
import { GOAL_ORDER } from "#/engine/run/plan.ts";
import type { RunningDto } from "#/lib/api-types.ts";
import { healthSummary } from "../run/garmin.ts";
import { runningState } from "../run/plan.ts";
import { allRuns } from "../run/runs.ts";

const r1 = (n: number | null | undefined) =>
	n == null ? null : Math.round(n * 10) / 10;

const runOut = (r: PlannedRun) => ({
	key: r.key,
	type: r.type,
	date: r.day == null ? null : isoOf(r.day),
	minutes: r.minutes,
	km: r.km,
	status: r.status,
	why: r.reasons.map((x) => x.text),
});

export function runPlanSummary(s: RunningDto = runningState()) {
	if (!s.plan)
		return {
			plan: null,
			note: "No run plan yet. The user sets a goal on the Run tab (walk-run return, 30 min, 5K, 10K, half, marathon).",
		};
	const step = s.ladder[s.step];
	return {
		goal: s.plan.goal,
		raceDate: s.plan.raceDate,
		phase: s.phase,
		level: s.level,
		walkRunStep:
			s.phase === "walk_run"
				? {
						step: s.step + 1,
						of: s.steps,
						runMin: step[0],
						walkMin: step[1],
						reps: step[2],
						greenSessionsAtStep: s.stepGreen,
					}
				: null,
		weeklyMinutesTarget: s.weeklyMinutes,
		continuousWeeks: s.buildWeeks,
		stepBackWeek: s.stepBack,
		timeline: s.timeline
			? {
					researchWeeks: s.timeline.researchWeeks,
					earliestGoalDate: isoOf(s.timeline.earliestDay),
					earliestRaceDate: isoOf(s.timeline.raceEarliestDay),
					raceOk: s.timeline.raceOk,
				}
			: null,
		thisWeek: s.week?.runs.map(runOut) ?? [],
		droppedThisWeek: s.week?.dropped.map(runOut) ?? [],
		calendarWarnings:
			s.week?.collisions.map((c) => ({ severity: c.severity, text: c.text })) ??
			[],
		lifting: s.week?.days.flatMap((d) =>
			d.items.flatMap((i) =>
				i.kind === "lift"
					? [
							{
								date: isoOf(d.day),
								name: i.lift.name,
								heavyLegs: i.lift.heavyLower,
								done: i.lift.done,
							},
						]
					: [],
			),
		),
		painGate: {
			state: s.gate.state,
			restUntil:
				s.gate.blockedUntil == null ? null : isoOf(s.gate.blockedUntil),
			seePhysio: s.gate.physio,
			legPainFlag: s.gate.painFlag,
			cadenceCue: s.gate.cadenceCue,
		},
		easyHeartRate: s.easyHr,
		recentPaceMinPerKm: r1(s.pace),
		recentChanges: s.log.slice(0, 6).map((l) => `${isoOf(l.day)}: ${l.text}`),
		goals: GOAL_ORDER,
	};
}

function runHistory(args: { weeks?: number }) {
	const weeks = Math.min(12, Math.max(1, args.weeks ?? 4));
	const s = runningState();
	const runs = allRuns();
	const since = s.today - weeks * 7;
	const recent = runs.filter((r) => r.day > since);
	return {
		weeks: s.load.slice(-weeks).map((w) => ({
			weekOf: isoOf(w.start),
			runMinutes: w.runMinutes,
			runKm: w.runKm,
			liftingLegSets: w.legSets,
			liftingSets: w.sets,
		})),
		runs: recent.slice(-20).map((r) => {
			const g = s.recent.find((x) => x.id === r.id)?.gate;
			return {
				date: isoOf(r.day),
				source: r.source,
				km: r.distanceM == null ? null : r1(r.distanceM / 1000),
				minutes: r1(r.durationS / 60),
				paceMinPerKm: r.distanceM
					? r1((r.movingS ?? r.durationS) / 60 / (r.distanceM / 1000))
					: null,
				avgHr: r.avgHr,
				cadenceSpm: r.avgCadence,
				rpe: r.rpe,
				painGate: g?.gate ?? null,
			};
		}),
	};
}

function painTrend(args: { days?: number }) {
	const days = Math.min(56, Math.max(1, args.days ?? 28));
	const s = runningState();
	const runs = allRuns().filter((r) => r.day > s.today - days);
	const checks = runs.flatMap((r) =>
		r.checkins.map((c) => ({
			date: isoOf(r.day),
			kind: c.kind,
			score: c.score,
			area: c.area,
			limp: c.limp,
			swelling: c.swelling,
		})),
	);
	const gates = s.recent
		.filter((r) => r.day > s.today - days && r.gate)
		.map((r) => r.gate?.gate);
	return {
		baseline: s.plan?.config.painBaseline ?? null,
		checkins: checks,
		gates: {
			green: gates.filter((g) => g === "green").length,
			amber: gates.filter((g) => g === "amber").length,
			red: gates.filter((g) => g === "red").length,
		},
		current: s.gate.state,
		seePhysio: s.gate.physio,
		runsWithoutCheckin: runs.filter((r) => r.checkins.length === 0).length,
	};
}

function health(args: { days?: number }) {
	const days = Math.min(28, Math.max(1, args.days ?? 14));
	const rows = healthSummary(days);
	if (rows.every((r) => !r.latest))
		return {
			note: "No health metrics from Garmin yet (the Garmin connection is optional).",
		};
	return {
		source: "Garmin",
		metrics: rows
			.filter((r) => r.latest)
			.map((r) => ({
				kind: r.kind,
				latest: r.latest,
				avg: r.series.length
					? r1(r.series.reduce((a, b) => a + b.value, 0) / r.series.length)
					: null,
				days: r.series.length,
			})),
	};
}

export const RUN_READ_TOOLS = { runHistory, painTrend, health, runPlanSummary };
