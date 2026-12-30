// The run plan: a knee-safe return to running for a lifter, from walk-run to the marathon.
// Deterministic and replayed from the logged runs and pain check-ins every time, so the plan
// can always say which run and which check-in moved it. Every planned run passes the pain gate
// (pain-gate.ts) and the single-run cap (caps.ts) last, so nothing (no goal, no override, no
// coach draft) can make a run longer than the cap.
//
// Structure (02 §8.5, §5):
// - Walk-run ladder (phase 1): WALK_RUN steps of (run min, walk min, reps) plus a 5-min walk
//   warm-up and cool-down, 3 sessions a week on non-consecutive days; a step advances after at
//   least 2 green sessions with session RPE ≤ 4 (02 §8.5 "2 sessions min",
//   advance_ladder_if(all_sessions_green_in_level and srpe_mean <= 4)). Graded walk-run ladders
//   are coaching/clinical models (NHS C25K; Warden et al. 2014) [W].
// - Continuous running (phase 2+): a weekly time target grows +10 %/week (at least +10 min while
//   under 2 h) only after a green, completed week; every 4th week steps back to 75 % (3:1); a
//   missed or amber week holds (02 §8.5 plan_next_week). The 10 % rule itself has no specific
//   support (Buist et al. 2008) [M]; > 30 %/week is associated with harm (Nielsen et al. 2014) [M]
//   — the per-run cap is the real gate (Frandsen et al. 2025) [M].
// - Intensity: 100 % easy until 8 weeks of continuous running; then strides; after 12 weeks one
//   quality session (≤ 10 % of the week's time hard) for 10K and up; a second for half and
//   marathon after 20 weeks. Easy share stays ≥ 80 % (02 §3.3: Seiler 2010 [M, descriptive];
//   Muñoz et al. 2014 [W–M]).
// - Long run: ≤ 35 % of the week early (Daniels 2014 [W]), ≤ 3 h for the marathon, and always
//   under the single-run cap, so it grows ≤ 8 % a session (02 §5).
// - Red gate: 3 days off, back 2 ladder steps (walk-run) or half the weekly volume (continuous);
//   amber: hold and cut the next run by 30 % (02 §8.5 gate_next_run, regress).
// - Never two runs on one day; a missed run is not made up later in the week (completion-based,
//   like the lifting plan).
// - A lifting deload week runs easy only at 75 % (02 §8.4); a week that raises leg sets holds
//   run volume (02 §3.2 rule 5, design choice).
import { tr } from "../text.ts";
import { type CapRun, capFor, capMinutes, SHORTEST_RUN_MIN } from "./caps.ts";
import { weekOf } from "./days.ts";
import {
	AMBER_CUT,
	escalate,
	type Gate,
	needsPhysio,
	type PainArea,
	RED_REST_DAYS,
} from "./pain-gate.ts";

export type Goal = "run30" | "5k" | "10k" | "half" | "marathon";
export const GOAL_ORDER: readonly Goal[] = [
	"run30",
	"5k",
	"10k",
	"half",
	"marathon",
];
export type RunType = "walk_run" | "easy" | "strides" | "quality" | "long";
export type Phase = "walk_run" | "continuous";

export type GoalSpec = {
	/** Run days a week alongside 3–4 lifting days (02 §5 table, §8.6 RUN_DAYS). */
	runDays: number;
	/** Peak weekly running time, minutes (02 §5 peak weekly volume at ~7 min/km). */
	peakWeekMin: number;
	/** Longest long run the goal table asks for, minutes (02 §5 peak long run; 3 h cap). */
	longMin: number;
	/** Realistic minimum from the first walk-run session, weeks (02 §5 table). */
	minWeeks: number;
	maxWeeks: number;
	/** Earliest race from the start, weeks (5K: 16 to race it). */
	raceWeeks: number;
	/** Weekly volume multipliers for the taper weeks, the race week last (02 §5). */
	taper: readonly number[];
	km: number | null;
	/** This level's peak volume opens only this many weeks after the start (02 §5 timelines). */
	unlockWeek: number;
};

// 02 §5 table. Weekly peaks are the table's km at an easy ~7 min/km. The long run is capped at
// LONG_SHARE_MAX of the week for every goal; where the table's peak long run is more than that
// share of its peak week (half, marathon), the share cap wins and the peak long run is shorter.
export const GOALS: Record<Goal, GoalSpec> = {
	run30: {
		runDays: 3,
		peakWeekMin: 120,
		longMin: 40,
		minWeeks: 8,
		maxWeeks: 12,
		raceWeeks: 8,
		taper: [],
		km: null,
		unlockWeek: 0,
	},
	"5k": {
		runDays: 3,
		peakWeekMin: 150,
		longMin: 50,
		minWeeks: 9,
		maxWeeks: 16,
		raceWeeks: 16,
		taper: [0.65],
		km: 5,
		unlockWeek: 0,
	},
	"10k": {
		runDays: 3,
		peakWeekMin: 230,
		longMin: 80,
		minWeeks: 22,
		maxWeeks: 26,
		raceWeeks: 22,
		taper: [0.6],
		km: 10,
		unlockWeek: 9,
	},
	half: {
		runDays: 4,
		peakWeekMin: 300,
		longMin: 120,
		minWeeks: 35,
		maxWeeks: 43,
		raceWeeks: 35,
		taper: [0.7, 0.5],
		km: 21.1,
		unlockWeek: 22,
	},
	marathon: {
		runDays: 4,
		peakWeekMin: 400,
		longMin: 180,
		minWeeks: 65,
		maxWeeks: 78,
		raceWeeks: 65,
		taper: [0.8, 0.6, 0.4],
		km: 42.2,
		unlockWeek: 35,
	},
};

/** (run min, walk min, reps) per ladder step (02 §8.5 WALK_RUN). */
export const WALK_RUN: readonly (readonly [number, number, number])[] = [
	[1, 2, 6],
	[2, 2, 6],
	[3, 2, 5],
	[4, 2, 5],
	[5, 2, 4],
	[6, 1, 4],
	[8, 1, 3],
	[10, 1, 3],
	[12, 1, 2],
	[15, 1, 2],
	[20, 1, 1],
	[30, 0, 1],
];
export const WARM_MIN = 5;
export const COOL_MIN = 5;
export const STEP_SESSIONS = 2;
export const STEP_RPE_MAX = 4;
export const LADDER_RUN_DAYS = 3;
export const MIN_RUN_MIN = 20;
export const LONG_RUN_CAP_MIN = 180;
/** Long run's largest share of the week's running (02 §5 long run: ≤ 30–35 %, Daniels). */
export const LONG_SHARE_MAX = 0.35;
/** A long run this long counts as a half done: the half block's capped peak long run is ~104 min. */
export const HALF_DONE_MIN = 100;

export const STEP_BACK_EVERY = 4;
export const STEP_BACK_MULT = 0.75;
export const RED_VOLUME_MULT = 0.5;
export const LIFT_DELOAD_MULT = 0.75;
export const LOW_READINESS_MULT = 0.8;
/** A run-free gap this long drops back into the ladder (no 30-day cap reference; design choice). */
export const RE_ENTRY_GAP_DAYS = 30;
export const RE_ENTRY_STEPS_BACK = 4;
export const STRIDES_AFTER_WEEKS = 8;
export const QUALITY_AFTER_WEEKS = 12;
export const SECOND_QUALITY_AFTER_WEEKS = 20;
export const HARD_SHARE_MAX = 0.2;
export const QUALITY_HARD_SHARE = 0.1;

/** Minutes of a ladder session: warm-up, reps of run + walk (the last walk is the cool-down). */
export function ladderMinutes(step: number, reps?: number): number {
	const [run, walk, n] = WALK_RUN[Math.min(step, WALK_RUN.length - 1)];
	const r = reps ?? n;
	return WARM_MIN + r * run + Math.max(0, r - 1) * walk + COOL_MIN;
}

const CONTINUOUS_START = LADDER_RUN_DAYS * ladderMinutes(WALK_RUN.length - 1);

// --- state --------------------------------------------------------------------------------

export type RunEvent = {
	id: string;
	day: number;
	minutes: number;
	km: number | null;
	rpe: number | null;
	/** Gate from the pain check-ins; null = not checked in (no progress, no cut). */
	gate: Gate | null;
	area: PainArea | null;
};

export type PlanSettings = {
	goal: Goal;
	startDay: number;
	startPhase: Phase;
	/** Ladder step to start at (0 for a fresh return). */
	startStep: number;
	raceDay: number | null;
};

export type LogEntry = { day: number; code: string; text: string };

export type RunState = {
	phase: Phase;
	step: number;
	stepGreen: number;
	stepRpe: number[];
	/** Weekly minutes target in the continuous phase. */
	base: number;
	/** Continuous weeks done (≥ 50 % of the target), for step-backs and quality. */
	buildWeeks: number;
	continuousSince: number | null;
	/** Last day of the rest after a red gate (no running up to and including it). */
	blockedUntil: number | null;
	/** The most recent checked run's gate, and whether a run came after it. */
	lastGate: {
		gate: Gate;
		day: number;
		area: PainArea | null;
		runId: string;
	} | null;
	runsSinceGate: number;
	reds: number[];
	ambers: number[];
	/** Weeks (Monday day numbers) whose weekly progression is held. */
	holdWeeks: number[];
	lastRunDay: number | null;
	longestEverMin: number;
	longestEverKm: number;
	log: LogEntry[];
};

export type ReplayInput = {
	plan: PlanSettings;
	/** All logged runs, oldest first (runs before the start only count for the cap). */
	runs: readonly RunEvent[];
	today: number;
	/** Weeks in which lifting raised leg sets: run volume holds (02 §3.2 rule 5). */
	legRaiseWeeks?: readonly number[];
};

const mean = (xs: readonly number[]) =>
	xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

function initial(plan: PlanSettings): RunState {
	const continuous = plan.startPhase === "continuous";
	return {
		phase: plan.startPhase,
		step: continuous
			? WALK_RUN.length - 1
			: Math.max(0, Math.min(WALK_RUN.length - 1, plan.startStep)),
		stepGreen: 0,
		stepRpe: [],
		base: continuous ? CONTINUOUS_START : 0,
		buildWeeks: 0,
		continuousSince: continuous ? plan.startDay : null,
		blockedUntil: null,
		lastGate: null,
		runsSinceGate: 0,
		reds: [],
		ambers: [],
		holdWeeks: [],
		lastRunDay: null,
		longestEverMin: 0,
		longestEverKm: 0,
		log: [],
	};
}

export const isStepBackWeek = (s: RunState) =>
	s.phase === "continuous" &&
	s.buildWeeks % STEP_BACK_EVERY === STEP_BACK_EVERY - 1;

/** Weeks since the plan started, at `week`. */
const weeksIn = (plan: PlanSettings, week: number) =>
	Math.floor((week - weekOf(plan.startDay)) / 7);

/** The weekly ceiling: the goal's peak, but only the levels already unlocked by time (02 §5). */
export function ceilingFor(
	plan: PlanSettings,
	s: Pick<RunState, "longestEverMin" | "longestEverKm">,
	week: number,
): number {
	const weeks = weeksIn(plan, week);
	let cap = GOALS.run30.peakWeekMin;
	for (const g of GOAL_ORDER) {
		const spec = GOALS[g];
		const halfDone =
			s.longestEverMin >= HALF_DONE_MIN || s.longestEverKm >= 21.1;
		if (weeks >= spec.unlockWeek && (g !== "marathon" || halfDone))
			cap = Math.max(cap, spec.peakWeekMin);
		if (g === plan.goal) break;
	}
	return Math.min(cap, GOALS[plan.goal].peakWeekMin);
}

function reEnter(s: RunState, day: number) {
	const from = s.phase === "continuous" ? WALK_RUN.length - 1 : s.step;
	s.phase = "walk_run";
	s.step = Math.max(0, from - RE_ENTRY_STEPS_BACK);
	s.stepGreen = 0;
	s.stepRpe = [];
	s.base = 0;
	s.buildWeeks = 0;
	s.continuousSince = null;
	s.log.push({
		day,
		code: "re_entry",
		text: tr({
			en: `${RE_ENTRY_GAP_DAYS}+ days without a run: back into the walk-run ladder at step ${s.step + 1}.`,
			sv: `${RE_ENTRY_GAP_DAYS}+ dagar utan löpning: tillbaka till gå-spring-stegen på steg ${s.step + 1}.`,
		}),
	});
}

function applyRun(s: RunState, r: RunEvent) {
	if (s.lastRunDay != null && r.day - s.lastRunDay >= RE_ENTRY_GAP_DAYS)
		reEnter(s, r.day);
	s.lastRunDay = r.day;
	s.longestEverMin = Math.max(s.longestEverMin, r.minutes);
	s.longestEverKm = Math.max(s.longestEverKm, r.km ?? 0);
	if (r.gate == null) {
		s.runsSinceGate++;
		return;
	}
	const gate = escalate(r.gate, r.day, s.ambers);
	if (r.gate === "amber") s.ambers.push(r.day);
	s.lastGate = { gate, day: r.day, area: r.area, runId: r.id };
	s.runsSinceGate = 0;
	if (gate === "red") {
		s.reds.push(r.day);
		s.blockedUntil = r.day + RED_REST_DAYS;
		s.holdWeeks.push(weekOf(r.day));
		if (s.phase === "walk_run") {
			s.step = Math.max(0, s.step - 2);
			s.stepGreen = 0;
			s.stepRpe = [];
			s.log.push({
				day: r.day,
				code: "red",
				text: tr({
					en: `Red pain check: ${RED_REST_DAYS} days off running, then back to ladder step ${s.step + 1}.`,
					sv: `Röd smärtkontroll: ${RED_REST_DAYS} dagar utan löpning, sedan tillbaka till steg ${s.step + 1}.`,
				}),
			});
		} else {
			s.base = Math.max(MIN_RUN_MIN * 2, Math.round(s.base * RED_VOLUME_MULT));
			s.log.push({
				day: r.day,
				code: "red",
				text: tr({
					en: `Red pain check: ${RED_REST_DAYS} days off running, then half the weekly time (${s.base} min).`,
					sv: `Röd smärtkontroll: ${RED_REST_DAYS} dagar utan löpning, sedan halva veckotiden (${s.base} min).`,
				}),
			});
		}
		return;
	}
	if (gate === "amber") {
		s.holdWeeks.push(weekOf(r.day));
		if (s.phase === "walk_run") {
			s.stepGreen = 0;
			s.stepRpe = [];
		}
		s.log.push({
			day: r.day,
			code: "amber",
			text: tr({
				en: "Amber pain check: the plan holds and the next run is at least 30 % shorter.",
				sv: "Gul smärtkontroll: planen står still och nästa löprunda blir minst 30 % kortare.",
			}),
		});
		return;
	}
	if (s.phase !== "walk_run") return;
	s.stepGreen++;
	if (r.rpe != null) s.stepRpe.push(r.rpe);
	const rpe = s.stepRpe.slice(-STEP_SESSIONS);
	if (
		s.stepGreen >= STEP_SESSIONS &&
		(rpe.length === 0 || mean(rpe) <= STEP_RPE_MAX)
	) {
		s.stepGreen = 0;
		s.stepRpe = [];
		if (s.step >= WALK_RUN.length - 1) {
			s.phase = "continuous";
			s.continuousSince = r.day;
			s.base = CONTINUOUS_START;
			s.buildWeeks = 0;
			s.log.push({
				day: r.day,
				code: "continuous",
				text: tr({
					en: "Walk-run ladder done: 30 minutes continuous. Weekly time now builds slowly.",
					sv: "Gå-spring-stegen klar: 30 minuter utan gångpauser. Veckotiden ökar nu långsamt.",
				}),
			});
		} else {
			s.step++;
			s.log.push({
				day: r.day,
				code: "step_up",
				text: tr({
					en: `Two green sessions: up to ladder step ${s.step + 1}.`,
					sv: `Två gröna pass: upp till steg ${s.step + 1}.`,
				}),
			});
		}
	}
}

function endWeek(
	s: RunState,
	input: ReplayInput,
	week: number,
	weekRuns: readonly RunEvent[],
	planned: number | null,
	stepBack: boolean,
) {
	if (s.phase !== "continuous" || planned == null) return;
	const actual = weekRuns.reduce((n, r) => n + r.minutes, 0);
	if (actual >= planned * 0.5) s.buildWeeks++;
	const day = week + 6;
	if (stepBack) return;
	if (s.holdWeeks.includes(week))
		return void s.log.push({
			day,
			code: "hold_pain",
			text: tr({
				en: "Held: a pain check this week wasn't green.",
				sv: "Oförändrat: en smärtkontroll i veckan var inte grön.",
			}),
		});
	if (input.legRaiseWeeks?.includes(week))
		return void s.log.push({
			day,
			code: "hold_legs",
			text: tr({
				en: "Held: lifting added leg sets this week; never both at once.",
				sv: "Oförändrat: styrkan fick fler benset i veckan; aldrig båda samtidigt.",
			}),
		});
	if (actual < planned * 0.8)
		return void s.log.push({
			day,
			code: "hold_missed",
			text: tr({
				en: "Held: the week's runs weren't all done.",
				sv: "Oförändrat: inte alla veckans löprundor blev gjorda.",
			}),
		});
	const inc = s.base < 120 ? Math.max(0.1 * s.base, 10) : 0.1 * s.base;
	const ceiling = ceilingFor(input.plan, s, week + 7);
	const next = Math.min(Math.round(s.base + inc), ceiling);
	if (next > s.base) {
		s.log.push({
			day,
			code: "build",
			text: tr({
				en: `Green week: weekly time ${s.base} → ${next} min.`,
				sv: `Grön vecka: veckotid ${s.base} → ${next} min.`,
			}),
		});
		s.base = next;
	}
}

/** Replays every run since the start into today's plan state. */
export function replay(input: ReplayInput): RunState {
	const s = initial(input.plan);
	const runs = input.runs
		.filter((r) => r.day >= input.plan.startDay && r.day <= input.today)
		.slice()
		.sort((a, b) => a.day - b.day);
	const last = weekOf(input.today);
	for (let week = weekOf(input.plan.startDay); week <= last; week += 7) {
		const weekRuns = runs.filter((r) => r.day >= week && r.day < week + 7);
		const planned =
			s.phase === "continuous" ? weekTarget(s, input.plan, week).total : null;
		const stepBack = isStepBackWeek(s);
		for (const r of weekRuns) applyRun(s, r);
		if (week + 7 <= input.today)
			endWeek(s, input, week, weekRuns, planned, stepBack);
	}
	if (
		s.lastRunDay != null &&
		input.today - s.lastRunDay >= RE_ENTRY_GAP_DAYS &&
		!(s.phase === "walk_run" && s.step === 0)
	)
		reEnter(s, input.today);
	return s;
}

// --- weekly targets -----------------------------------------------------------------------

export type RunSpec = {
	type: RunType;
	minutes: number;
	/** Minutes at hard effort (quality reps, strides). */
	hardMinutes: number;
	/** Ladder step and reps for walk-run sessions. */
	step?: number;
	reps?: number;
	/** Quality reps: [hard min, easy min, reps]. */
	intervals?: [number, number, number];
};

export type WeekTarget = {
	total: number;
	runs: RunSpec[];
	codes: string[];
};

/** Has every gate in the last `days` been green? (No amber or red.) */
export const greenFor = (s: RunState, day: number, days: number) =>
	![...s.ambers, ...s.reds].some((d) => d > day - days && d <= day);

export function weekTarget(
	s: RunState,
	plan: PlanSettings,
	week: number,
	opts: { liftDeload?: boolean } = {},
): WeekTarget {
	if (s.phase === "walk_run") {
		const minutes = ladderMinutes(s.step);
		return {
			total: minutes * LADDER_RUN_DAYS,
			runs: Array.from({ length: LADDER_RUN_DAYS }, () => ({
				type: "walk_run" as const,
				minutes,
				hardMinutes: 0,
				step: s.step,
				reps: WALK_RUN[s.step][2],
			})),
			codes: ["ladder"],
		};
	}
	const goal = GOALS[plan.goal];
	const codes: string[] = [];
	let total = s.base;
	if (isStepBackWeek(s)) {
		total *= STEP_BACK_MULT;
		codes.push("step_back");
	}
	if (plan.raceDay != null && goal.taper.length) {
		const toRace = Math.floor((weekOf(plan.raceDay) - week) / 7);
		if (toRace >= 0 && toRace < goal.taper.length) {
			total = s.base * goal.taper[goal.taper.length - 1 - toRace];
			codes.push("taper");
		}
	}
	const easyOnly = Boolean(opts.liftDeload);
	if (easyOnly) {
		total *= LIFT_DELOAD_MULT;
		codes.push("lift_deload");
	}
	const day = week;
	const green21 = greenFor(s, day, 21);
	const strides = !easyOnly && s.buildWeeks >= STRIDES_AFTER_WEEKS && green21;
	const quality =
		!easyOnly &&
		s.buildWeeks >= QUALITY_AFTER_WEEKS &&
		green21 &&
		plan.goal !== "run30" &&
		plan.goal !== "5k";
	const second =
		quality &&
		(plan.goal === "half" || plan.goal === "marathon") &&
		s.buildWeeks >= SECOND_QUALITY_AFTER_WEEKS;
	const n = goal.runDays;
	const long = Math.floor(
		Math.min(total * LONG_SHARE_MAX, LONG_RUN_CAP_MIN, goal.longMin),
	);
	const runs: RunSpec[] = [];
	const [hardRep, easyRep] =
		plan.goal === "half" || plan.goal === "marathon" ? [8, 3] : [3, 2];
	// ≤ 10 % of the week hard (02 §3.3), in reps of at least two; a second session only when
	// the hard time still splits into two real sessions.
	const repsEach = (sessions: number) =>
		Math.floor((total * QUALITY_HARD_SHARE) / sessions / hardRep);
	const nQuality =
		second && repsEach(2) >= 2 ? 2 : quality && repsEach(1) >= 2 ? 1 : 0;
	let qualityMinutes = 0;
	for (let q = 0; q < nQuality; q++) {
		const reps = repsEach(nQuality);
		const minutes = 10 + reps * hardRep + (reps - 1) * easyRep + 10;
		qualityMinutes += minutes;
		runs.push({
			type: "quality",
			minutes,
			hardMinutes: reps * hardRep,
			intervals: [hardRep, easyRep, reps],
		});
	}
	const easyCount = Math.max(0, n - 1 - runs.length);
	const easyEach = Math.floor(
		Math.max(
			MIN_RUN_MIN,
			(total - long - qualityMinutes) / Math.max(1, easyCount),
		),
	);
	const easy: RunSpec[] = Array.from({ length: easyCount }, (_, i) =>
		strides && i < 2
			? { type: "strides", minutes: easyEach, hardMinutes: 5 * (20 / 60) }
			: { type: "easy", minutes: easyEach, hardMinutes: 0 },
	);
	// Order: easy first, quality mid-week, the long run last (weekend).
	const ordered: RunSpec[] = [
		...easy.slice(0, 1),
		...runs,
		...easy.slice(1),
		{ type: "long", minutes: Math.max(long, MIN_RUN_MIN), hardMinutes: 0 },
	];
	// 80/20 by time (02 §3.3): drop strides, then quality, until hard ≤ 20 %.
	const hard = () => ordered.reduce((m, r) => m + r.hardMinutes, 0);
	const sum = () => ordered.reduce((m, r) => m + r.minutes, 0);
	for (const t of ["strides", "quality"] as const)
		while (hard() > HARD_SHARE_MAX * sum()) {
			const i = ordered.findIndex((r) => r.type === t);
			if (i < 0) break;
			ordered[i] = {
				type: "easy",
				minutes: Math.max(MIN_RUN_MIN, ordered[i].minutes),
				hardMinutes: 0,
			};
		}
	// The share cap holds on the minutes actually planned (easy runs round down).
	const li = ordered.length - 1;
	const others = sum() - ordered[li].minutes;
	const maxLong = Math.max(
		MIN_RUN_MIN,
		Math.floor((LONG_SHARE_MAX * others) / (1 - LONG_SHARE_MAX)),
	);
	if (ordered[li].minutes > maxLong)
		ordered[li] = { ...ordered[li], minutes: maxLong };
	return { total: Math.round(sum()), runs: ordered, codes };
}

// --- the week's planned runs (gated and capped) --------------------------------------------

export type Step =
	| {
			kind:
				| "warmup"
				| "run"
				| "walk"
				| "hard"
				| "recover"
				| "stride"
				| "cooldown";
			seconds: number;
	  }
	| { kind: "repeat"; times: number; steps: Step[] };

export type Reason = { code: string; text: string };

export type PlannedRun = {
	key: string;
	index: number;
	type: RunType;
	minutes: number;
	/** Estimated from the recent easy pace; null without one. */
	km: number | null;
	steps: Step[];
	/** The walk-run ladder step it follows (0-based), after any trimming. */
	ladderStep?: number;
	hardMinutes: number;
	status: "planned" | "done" | "blocked";
	reasons: Reason[];
	/** Day it was planned for (scheduler) or done on. */
	day: number | null;
	doneRunId: string | null;
	cadenceCue: boolean;
};

export type Override = {
	/** Day number the run was moved to. */
	day?: number;
	type?: RunType;
	/** Shorter than planned (never longer: the cap and the plan both still apply). */
	minutes?: number;
};

export type WeekInput = {
	plan: PlanSettings;
	state: RunState;
	week: number;
	today: number;
	/** Every logged run (for the 30-day cap), with day numbers. */
	runs: readonly (CapRun & { id: string })[];
	/** Runs done this week, oldest first. */
	done: readonly {
		id: string;
		day: number;
		minutes: number;
		km: number | null;
	}[];
	/**
	 * Runs she did as a walk instead (Health & energy's "Walk only"), by plan index, on the
	 * walk's day. Handled, so not placed again, but not runs: not in `runs` or `done`.
	 */
	walked?: readonly { index: number; day: number }[];
	overrides?: Readonly<Record<string, Override>>;
	/** Lower-body pain flags from chat or the gate (red/amber on knee, hip, ankle, whole body). */
	painFlag?: "red" | "amber" | null;
	/**
	 * Running is on hold for another reason (the Health & energy goal's light, pregnancy or
	 * early-postpartum mode, research 05 §5.3–5.4): every run not done is blocked with it.
	 */
	held?: Reason | null;
	liftDeload?: boolean;
	readinessLow?: boolean;
	/** Recent easy pace, minutes per km (for distance estimates and the distance cap). */
	pace?: number | null;
};

function seconds(min: number) {
	return Math.max(0, Math.round(min * 60));
}

/** Five 20-second strides with a minute's jog after each. */
const STRIDES_MIN = 5 * (20 / 60 + 1);

/** The structured steps of a run (warm-up, intervals, cool-down) for the screen and the watch. */
export function stepsFor(spec: RunSpec): Step[] {
	// A session cut to under 11 minutes gets a shorter walk before and after.
	const edge = Math.min(WARM_MIN, (spec.minutes - 1) / 2);
	if (spec.type === "walk_run") {
		const [run, walk, n] = WALK_RUN[spec.step ?? 0];
		const reps = spec.reps ?? n;
		const body: Step[] =
			reps > 1 && walk > 0
				? [
						{
							kind: "repeat",
							times: reps - 1,
							steps: [
								{ kind: "run", seconds: seconds(run) },
								{ kind: "walk", seconds: seconds(walk) },
							],
						},
						{ kind: "run", seconds: seconds(run) },
					]
				: [{ kind: "run", seconds: seconds(run * reps) }];
		return [
			{ kind: "warmup", seconds: seconds(edge) },
			...body,
			{ kind: "cooldown", seconds: seconds(edge) },
		];
	}
	if (spec.type === "quality" && spec.intervals) {
		const [hard, easy, reps] = spec.intervals;
		return [
			{ kind: "warmup", seconds: seconds(10) },
			...(reps > 1
				? [
						{
							kind: "repeat" as const,
							times: reps - 1,
							steps: [
								{ kind: "hard" as const, seconds: seconds(hard) },
								{ kind: "recover" as const, seconds: seconds(easy) },
							],
						},
					]
				: []),
			{ kind: "hard", seconds: seconds(hard) },
			{ kind: "cooldown", seconds: seconds(10) },
		];
	}
	if (spec.type === "strides") {
		const body = spec.minutes - WARM_MIN - COOL_MIN - STRIDES_MIN;
		return [
			{ kind: "warmup", seconds: seconds(WARM_MIN) },
			{ kind: "run", seconds: seconds(Math.max(5, body)) },
			{
				kind: "repeat",
				times: 5,
				steps: [
					{ kind: "stride", seconds: 20 },
					{ kind: "recover", seconds: 60 },
				],
			},
			{ kind: "cooldown", seconds: seconds(COOL_MIN) },
		];
	}
	return [
		{ kind: "warmup", seconds: seconds(edge) },
		{ kind: "run", seconds: seconds(Math.max(1, spec.minutes - 2 * edge)) },
		{ kind: "cooldown", seconds: seconds(edge) },
	];
}

/** Total minutes of a step list. */
export function stepMinutes(steps: readonly Step[]): number {
	let s = 0;
	for (const st of steps)
		s +=
			st.kind === "repeat"
				? st.times * st.steps.reduce((n, x) => n + stepMinutes([x]) * 60, 0)
				: st.seconds;
	return s / 60;
}

const TYPE_ORDER: Record<RunType, number> = {
	walk_run: 0,
	easy: 1,
	strides: 2,
	long: 3,
	quality: 4,
};
/** Is `to` a harder run than `from`? */
export const harder = (from: RunType, to: RunType) =>
	TYPE_ORDER[to] > TYPE_ORDER[from];

/** The spec a run type gets in this week's plan (used by overrides and drafts). */
export function specFor(
	type: RunType,
	target: WeekTarget,
	state: RunState,
): RunSpec {
	const same = target.runs.find((r) => r.type === type);
	if (same) return same;
	const easy = target.runs.find(
		(r) => r.type === "easy" || r.type === "strides",
	);
	const base = easy?.minutes ?? MIN_RUN_MIN;
	if (type === "walk_run")
		return {
			type,
			minutes: ladderMinutes(state.step),
			hardMinutes: 0,
			step: state.step,
			reps: WALK_RUN[state.step][2],
		};
	if (type === "strides")
		return { type, minutes: base, hardMinutes: 5 * (20 / 60) };
	if (type === "quality") {
		const reps = 2;
		return {
			type,
			minutes: 10 + reps * 3 + 2 + 10,
			hardMinutes: reps * 3,
			intervals: [3, 2, reps],
		};
	}
	return { type, minutes: base, hardMinutes: 0 };
}

/**
 * Trim a spec to `limit` minutes, but never under the shortest run: walk-run sessions lose whole reps and then go down the
 * ladder until one fits, quality sessions lose reps, a run too short for its strides becomes
 * easy, continuous runs get shorter.
 */
export function trimTo(spec: RunSpec, max: number): RunSpec {
	const limit = Math.max(max, SHORTEST_RUN_MIN);
	if (spec.minutes <= limit) return spec;
	if (spec.type === "walk_run") {
		let step = spec.step ?? 0;
		let reps = spec.reps ?? WALK_RUN[step][2];
		while (ladderMinutes(step, reps) > limit) {
			if (reps > 1) reps--;
			else if (step > 0) reps = WALK_RUN[--step][2];
			else return { ...spec, step, reps, minutes: Math.floor(limit) };
		}
		return { ...spec, step, reps, minutes: ladderMinutes(step, reps) };
	}
	if (
		spec.type === "strides" &&
		Math.floor(limit) < WARM_MIN + 5 + STRIDES_MIN + COOL_MIN
	)
		return { type: "easy", minutes: Math.floor(limit), hardMinutes: 0 };
	if (spec.type === "quality" && spec.intervals) {
		const [hard, easy, n] = spec.intervals;
		let reps = n;
		const total = (r: number) => 20 + r * hard + (r - 1) * easy;
		while (reps > 1 && total(reps) > limit) reps--;
		if (total(reps) > limit)
			return { type: "easy", minutes: Math.floor(limit), hardMinutes: 0 };
		return {
			...spec,
			minutes: total(reps),
			hardMinutes: reps * hard,
			intervals: [hard, easy, reps],
		};
	}
	return { ...spec, minutes: Math.floor(limit) };
}

/** This week's runs: done ones as logged, the rest planned, gated and capped (02 §8.5). */
export function weekRuns(input: WeekInput): {
	target: WeekTarget;
	runs: PlannedRun[];
	blockedUntil: number | null;
	physio: boolean;
} {
	const { state, plan, week, today } = input;
	const target = weekTarget(state, plan, week, {
		liftDeload: input.liftDeload,
	});
	const out: PlannedRun[] = [];
	const done = [...input.done].sort((a, b) => a.day - b.day);
	const walked = new Map(
		(input.walked ?? [])
			.filter((w) => w.index < target.runs.length)
			.map((w) => [w.index, w.day]),
	);
	const count = Math.max(target.runs.length, done.length + walked.size);
	let amberPending =
		state.lastGate?.gate === "amber" && state.runsSinceGate === 0;
	let nextDone = 0;
	for (let i = 0; i < count; i++) {
		const key = `${week}:${i}`;
		const walkDay = walked.get(i);
		const spec0 = target.runs[i];
		if (walkDay != null && spec0) {
			out.push({
				key,
				index: i,
				type: spec0.type,
				minutes: spec0.minutes,
				km: null,
				steps: [],
				hardMinutes: 0,
				status: "done",
				reasons: [
					{
						code: "walked",
						text: tr({
							en: "Done as a walk instead.",
							sv: "Gjord som promenad i stället.",
						}),
					},
				],
				day: walkDay,
				doneRunId: null,
				cadenceCue: false,
			});
			continue;
		}
		const d = done[nextDone];
		if (d) {
			nextDone++;
			out.push({
				key,
				index: i,
				type: target.runs[i]?.type ?? "easy",
				minutes: d.minutes,
				km: d.km,
				steps: [],
				hardMinutes: 0,
				status: "done",
				reasons: [],
				day: d.day,
				doneRunId: d.id,
				cadenceCue: false,
			});
			continue;
		}
		const ov = input.overrides?.[key];
		let spec = target.runs[i];
		if (!spec) continue;
		const reasons: Reason[] = [];
		if (ov?.type && ov.type !== spec.type) {
			spec = specFor(ov.type, target, state);
			reasons.push({
				code: "override_type",
				text: tr({ en: "Run type changed.", sv: "Löptypen ändrad." }),
			});
		}
		const day = ov?.day ?? null;
		// A run without a day can go on the first open day: after a red-check rest, the day
		// after it. Rest that runs past the week blocks it.
		const onDay = day ?? Math.max(today, week, (state.blockedUntil ?? -1) + 1);
		let cadenceCue = false;
		let status: PlannedRun["status"] = "planned";
		if (
			state.blockedUntil != null &&
			(onDay <= state.blockedUntil || onDay >= week + 7)
		) {
			status = "blocked";
			reasons.push({
				code: "red_rest",
				text: tr({
					en: "Rest from running after a red pain check.",
					sv: "Vila från löpning efter en röd smärtkontroll.",
				}),
			});
		}
		if (input.painFlag === "red") {
			status = "blocked";
			reasons.push({
				code: "pain_flag",
				text: tr({
					en: "An active pain flag on the legs pauses running until it's cleared.",
					sv: "En aktiv smärtflagga på benen pausar löpningen tills den är borttagen.",
				}),
			});
		}
		if (input.held) {
			status = "blocked";
			reasons.push(input.held);
		}
		if (input.painFlag === "amber" || amberPending) {
			if (
				spec.type === "quality" ||
				spec.type === "long" ||
				spec.type === "strides"
			)
				spec = { ...spec, type: "easy", hardMinutes: 0, intervals: undefined };
			spec = trimTo(spec, spec.minutes * AMBER_CUT);
			reasons.push({
				code: "amber_cut",
				text: tr({
					en: "At least 30 % shorter, easy and flat after an amber pain check.",
					sv: "Minst 30 % kortare, lugnt och på plan mark efter en gul smärtkontroll.",
				}),
			});
			cadenceCue = true;
			amberPending = false;
		}
		if (input.readinessLow && onDay === today) {
			if (spec.type === "quality" || spec.type === "strides")
				spec = { ...spec, type: "easy", hardMinutes: 0, intervals: undefined };
			spec = trimTo(spec, spec.minutes * LOW_READINESS_MULT);
			reasons.push({
				code: "readiness_low",
				text: tr({
					en: "Easy and 20 % shorter: low readiness today.",
					sv: "Lugnt och 20 % kortare: låg dagsform i dag.",
				}),
			});
		}
		if (ov?.minutes != null && ov.minutes < spec.minutes) {
			spec = trimTo(spec, ov.minutes);
			reasons.push({
				code: "override_minutes",
				text: tr({ en: "Shortened.", sv: "Förkortad." }),
			});
		}
		// The single-run cap is applied last, so nothing above can lift a run past it.
		const cap = capFor(input.runs, onDay);
		const pace = input.pace ?? null;
		const limit = capMinutes(cap, pace);
		if (spec.minutes > limit) {
			spec = trimTo(spec, limit);
			reasons.push({
				code: cap.allowance ? "first_run" : "spike_cap",
				text: cap.allowance
					? tr({
							en: "No run in the last 30 days: kept to a first-session length.",
							sv: "Ingen löpning de senaste 30 dagarna: hålls till längden för ett första pass.",
						})
					: tr({
							en: `Capped at +8 % over your longest run in 30 days (${Math.round(cap.reference?.minutes ?? 0)} min).`,
							sv: `Max +8 % över din längsta runda de senaste 30 dagarna (${Math.round(cap.reference?.minutes ?? 0)} min).`,
						}),
			});
		}
		out.push({
			key,
			index: i,
			type: spec.type,
			minutes: Math.round(spec.minutes),
			km: pace ? Math.round((spec.minutes / pace) * 10) / 10 : null,
			steps: stepsFor(spec),
			...(spec.type === "walk_run" ? { ladderStep: spec.step } : {}),
			hardMinutes: spec.hardMinutes,
			status,
			reasons,
			day,
			doneRunId: null,
			cadenceCue,
		});
	}
	return {
		target,
		runs: out,
		blockedUntil: state.blockedUntil,
		physio: needsPhysio(state.reds, today),
	};
}

// --- levels and timeline -------------------------------------------------------------------

export type Level = "walk_run" | Goal;
export const LEVELS: readonly Level[] = ["walk_run", ...GOAL_ORDER];

/** The highest level reached: by phase, then by the longest run done. */
export function levelOf(s: RunState): Level {
	if (s.phase === "walk_run") return "walk_run";
	if (s.longestEverKm >= 42.2) return "marathon";
	if (s.longestEverKm >= 21.1) return "half";
	if (s.longestEverKm >= 10) return "10k";
	if (s.longestEverKm >= 5) return "5k";
	return "run30";
}

export type Timeline = {
	goal: Goal;
	/** Weeks from the start the engine's own progression needs if every week is green. */
	projectedWeeks: number;
	/** The research's realistic range from the start (02 §5). */
	researchWeeks: [number, number];
	/** max(projected, research minimum): the earliest the goal is realistic. */
	earliestWeeks: number;
	earliestDay: number;
	/** Earliest sensible race day (adds the taper). */
	raceEarliestDay: number;
	raceOk: boolean | null;
};

/** Earliest realistic goal date: simulate green weeks from today, floor at the research minimum. */
export function timeline(
	plan: PlanSettings,
	s: RunState,
	today: number,
): Timeline {
	const goal = GOALS[plan.goal];
	const sim: RunState = structuredClone(s);
	const startWeek = weekOf(plan.startDay);
	let week = weekOf(today);
	let long = Math.max(
		sim.longestEverMin,
		sim.phase === "continuous" ? ladderMinutes(WALK_RUN.length - 1) : 0,
	);
	// The long run the plan itself sets this week (table peak, share cap, 3 h cap).
	let plannedLong = Number.POSITIVE_INFINITY;
	const reached = () =>
		sim.phase === "continuous" &&
		(plan.goal === "run30" ||
			(sim.base >= goal.peakWeekMin && long >= plannedLong));
	let guard = 0;
	while (!reached() && guard++ < 260) {
		if (sim.phase === "walk_run") {
			// Three green sessions a week, two per step.
			for (let k = 0; k < LADDER_RUN_DAYS; k++) {
				sim.stepGreen++;
				if (sim.stepGreen >= STEP_SESSIONS) {
					sim.stepGreen = 0;
					if (sim.step >= WALK_RUN.length - 1) {
						sim.phase = "continuous";
						sim.base = CONTINUOUS_START;
						sim.buildWeeks = 0;
						long = ladderMinutes(WALK_RUN.length - 1);
						break;
					}
					sim.step++;
				}
			}
		} else {
			const t = weekTarget(sim, plan, week);
			plannedLong = t.runs.find((r) => r.type === "long")?.minutes ?? 0;
			long = Math.max(long, Math.min(plannedLong, Math.floor(long * 1.08)));
			const stepBack = isStepBackWeek(sim);
			sim.buildWeeks++;
			if (!stepBack) {
				const inc =
					sim.base < 120 ? Math.max(0.1 * sim.base, 10) : 0.1 * sim.base;
				sim.longestEverMin = Math.max(sim.longestEverMin, long);
				sim.base = Math.min(
					Math.round(sim.base + inc),
					ceilingFor(plan, sim, week + 7),
				);
			}
		}
		week += 7;
	}
	const projectedWeeks = Math.ceil((week - startWeek) / 7);
	const earliestWeeks = Math.max(projectedWeeks, goal.minWeeks);
	const earliestDay = startWeek + earliestWeeks * 7;
	const raceEarliestDay = Math.max(
		startWeek + goal.raceWeeks * 7,
		earliestDay + goal.taper.length * 7,
	);
	return {
		goal: plan.goal,
		projectedWeeks,
		researchWeeks: [goal.minWeeks, goal.maxWeeks],
		earliestWeeks,
		earliestDay,
		raceEarliestDay,
		raceOk: plan.raceDay == null ? null : plan.raceDay >= raceEarliestDay,
	};
}
