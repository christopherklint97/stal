// Comeback starter programme: an experienced lifter returning after months off, who wants
// to avoid heavy soreness in the first sessions. Deterministic; every number below comes from
// a rule here, and each rule names its source in 02-training-science (section numbers) or is
// marked "design choice". The adaptive engine (progression, deload triggers) is Phase 2.
//
// Shape: a 2–3 week ramp-in at about half the target volume and RPE 6–7 (3–4 RIR), then a
// 4-week build at 10 → 12 hard sets per muscle per week, then a volume deload week.

import { e1rm, pctFor, rirOf } from "./e1rm.ts";
import { roundLoad } from "./plates.ts";
import {
	DEFAULT_SETTINGS,
	type GymSettings,
	type LoadType,
} from "./settings.ts";
import { num, sessionTitle, tr } from "./text.ts";

export type MainLift = "squat" | "bench" | "deadlift" | "ohp";
export const MAIN_LIFTS: readonly MainLift[] = [
	"squat",
	"bench",
	"deadlift",
	"ohp",
];

export const MAIN_LIFT_EXERCISE: Record<MainLift, string> = {
	squat: "Barbell_Squat",
	bench: "Barbell_Bench_Press_-_Medium_Grip",
	deadlift: "Barbell_Deadlift",
	ohp: "Standing_Military_Press",
};

/** Volume groups: the muscles weekly hard sets are counted for (02 §1.2). */
export type Group =
	| "chest"
	| "back"
	| "shoulders"
	| "quads"
	| "hamstrings"
	| "glutes"
	| "biceps"
	| "triceps"
	| "calves"
	| "abs";

/** Groups the programme sets a direct target for. */
export const MAJOR_GROUPS: readonly Group[] = [
	"chest",
	"back",
	"shoulders",
	"quads",
	"hamstrings",
];
export const ARM_GROUPS: readonly Group[] = ["biceps", "triceps"];
export const MINOR_GROUPS: readonly Group[] = ["calves", "abs"];

export type Role = "main" | "secondary" | "accessory";

export type Slot = {
	ex: string;
	group: Group;
	/** Synergists count 0.5 set each (fractional counting, Pelland et al. 2026; 02 §1.2). */
	syn?: Group[];
	role: Role;
	reps: [number, number];
	isolation?: boolean;
	/** Squat and deadlift variants: never planned close to failure (02 §1.1). */
	spinal?: boolean;
	lift?: MainLift;
	superset?: string;
	loadType: LoadType;
};

// Exercise slots (ids from free-exercise-db). Rep ranges: heavy main lifts low reps, other
// compounds moderate, isolation higher (02 §1.2 strength default: 3–6 sets of 1–6 reps on main
// lifts plus hypertrophy volume; ranges are a design choice within that).
const S = {
	squat: {
		ex: "Barbell_Squat",
		group: "quads",
		syn: ["glutes"],
		role: "main",
		reps: [5, 8],
		spinal: true,
		lift: "squat",
		loadType: "barbell",
	},
	squat2: {
		ex: "Barbell_Squat",
		group: "quads",
		syn: ["glutes"],
		role: "secondary",
		reps: [8, 10],
		spinal: true,
		lift: "squat",
		loadType: "barbell",
	},
	bench: {
		ex: "Barbell_Bench_Press_-_Medium_Grip",
		group: "chest",
		syn: ["triceps", "shoulders"],
		role: "main",
		reps: [5, 8],
		lift: "bench",
		loadType: "barbell",
	},
	bench2: {
		ex: "Barbell_Bench_Press_-_Medium_Grip",
		group: "chest",
		syn: ["triceps", "shoulders"],
		role: "secondary",
		reps: [8, 10],
		lift: "bench",
		loadType: "barbell",
	},
	deadlift: {
		ex: "Barbell_Deadlift",
		group: "hamstrings",
		syn: ["glutes", "back"],
		role: "main",
		reps: [4, 6],
		spinal: true,
		lift: "deadlift",
		loadType: "barbell",
	},
	ohp: {
		ex: "Standing_Military_Press",
		group: "shoulders",
		syn: ["triceps"],
		role: "main",
		reps: [5, 8],
		lift: "ohp",
		loadType: "barbell",
	},
	rdl: {
		ex: "Romanian_Deadlift",
		group: "hamstrings",
		syn: ["glutes"],
		role: "secondary",
		reps: [8, 10],
		spinal: true,
		loadType: "barbell",
	},
	rowBb: {
		ex: "Bent_Over_Barbell_Row",
		group: "back",
		syn: ["biceps"],
		role: "secondary",
		reps: [6, 10],
		loadType: "barbell",
	},
	rowCable: {
		ex: "Seated_Cable_Rows",
		group: "back",
		syn: ["biceps"],
		role: "accessory",
		reps: [8, 12],
		loadType: "cable",
	},
	rowDb: {
		ex: "One-Arm_Dumbbell_Row",
		group: "back",
		syn: ["biceps"],
		role: "accessory",
		reps: [8, 12],
		loadType: "dumbbell",
	},
	pulldown: {
		ex: "Wide-Grip_Lat_Pulldown",
		group: "back",
		syn: ["biceps"],
		role: "accessory",
		reps: [8, 12],
		loadType: "cable",
	},
	inclineDb: {
		ex: "Incline_Dumbbell_Press",
		group: "chest",
		syn: ["triceps", "shoulders"],
		role: "accessory",
		reps: [8, 12],
		loadType: "dumbbell",
	},
	fly: {
		ex: "Butterfly",
		group: "chest",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "machine",
	},
	lateral: {
		ex: "Side_Lateral_Raise",
		group: "shoulders",
		role: "accessory",
		reps: [12, 15],
		isolation: true,
		loadType: "dumbbell",
	},
	facePull: {
		ex: "Face_Pull",
		group: "shoulders",
		syn: ["back"],
		role: "accessory",
		reps: [12, 15],
		isolation: true,
		loadType: "cable",
	},
	legPress: {
		ex: "Leg_Press",
		group: "quads",
		syn: ["glutes"],
		role: "accessory",
		reps: [10, 12],
		loadType: "machine",
	},
	legExt: {
		ex: "Leg_Extensions",
		group: "quads",
		role: "accessory",
		reps: [12, 15],
		isolation: true,
		loadType: "machine",
	},
	curlSeated: {
		ex: "Seated_Leg_Curl",
		group: "hamstrings",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "machine",
	},
	curlLying: {
		ex: "Lying_Leg_Curls",
		group: "hamstrings",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "machine",
	},
	calfStand: {
		ex: "Standing_Calf_Raises",
		group: "calves",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "machine",
	},
	calfSeat: {
		ex: "Seated_Calf_Raise",
		group: "calves",
		role: "accessory",
		reps: [12, 15],
		isolation: true,
		loadType: "machine",
	},
	curlDb: {
		ex: "Dumbbell_Bicep_Curl",
		group: "biceps",
		role: "accessory",
		reps: [10, 12],
		isolation: true,
		loadType: "dumbbell",
	},
	curlHammer: {
		ex: "Hammer_Curls",
		group: "biceps",
		role: "accessory",
		reps: [10, 12],
		isolation: true,
		loadType: "dumbbell",
	},
	pushdown: {
		ex: "Triceps_Pushdown_-_Rope_Attachment",
		group: "triceps",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "cable",
	},
	ohExt: {
		ex: "Cable_Rope_Overhead_Triceps_Extension",
		group: "triceps",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "cable",
	},
	crunch: {
		ex: "Cable_Crunch",
		group: "abs",
		role: "accessory",
		reps: [10, 15],
		isolation: true,
		loadType: "cable",
	},
	legRaise: {
		ex: "Hanging_Leg_Raise",
		group: "abs",
		role: "accessory",
		reps: [8, 15],
		isolation: true,
		loadType: "bodyweight",
	},
} satisfies Record<string, Slot>;

const ss = (slot: Slot, group: string): Slot => ({ ...slot, superset: group });

export type Template = { title: string; slots: Slot[] }[];

// Splits (02 §1.3): train every muscle at least 2×/week; squat and bench 2×/week, deadlift
// 1–2×/week; with volume equated, frequency mostly spreads volume. Session layouts follow the
// engine spec §8.6 templates (Upper/Lower ×2: L1 heavy squat, U1, L2 deadlift + hypertrophy, U2;
// full body A lower-heavy / B upper-biased). 5 and 6 days are a design choice that keeps each
// muscle at 2×/week with smaller sessions.
export const TEMPLATES: Record<3 | 4 | 5 | 6, Template> = {
	3: [
		{
			title: "Full body A",
			slots: [S.squat, S.bench, S.rowCable, S.curlSeated, S.lateral, S.crunch],
		},
		{
			title: "Full body B",
			slots: [
				S.deadlift,
				S.ohp,
				S.pulldown,
				S.inclineDb,
				S.legExt,
				ss(S.curlDb, "A"),
				ss(S.pushdown, "A"),
			],
		},
		{
			title: "Full body C",
			slots: [
				S.squat2,
				S.bench2,
				S.rowDb,
				S.rdl,
				S.facePull,
				S.calfStand,
				ss(S.curlHammer, "A"),
				ss(S.ohExt, "A"),
			],
		},
	],
	4: [
		{
			title: "Upper 1",
			slots: [
				S.bench,
				S.rowBb,
				S.inclineDb,
				S.pulldown,
				S.lateral,
				ss(S.pushdown, "A"),
				ss(S.curlHammer, "A"),
			],
		},
		{
			title: "Lower 1",
			slots: [S.squat, S.rdl, S.legExt, S.curlSeated, S.calfStand, S.crunch],
		},
		{
			title: "Upper 2",
			slots: [
				S.ohp,
				S.bench2,
				S.rowCable,
				S.facePull,
				ss(S.curlDb, "A"),
				ss(S.ohExt, "A"),
			],
		},
		{
			title: "Lower 2",
			slots: [S.deadlift, S.squat2, S.curlLying, S.calfSeat, S.legRaise],
		},
	],
	5: [
		{
			title: "Lower",
			slots: [S.squat, S.rdl, S.legExt, S.curlSeated, S.calfStand, S.crunch],
		},
		{
			title: "Upper",
			slots: [
				S.bench,
				S.rowBb,
				S.pulldown,
				S.lateral,
				ss(S.curlDb, "A"),
				ss(S.pushdown, "A"),
			],
		},
		{
			title: "Pull",
			slots: [S.deadlift, S.rowCable, S.facePull, S.curlHammer],
		},
		{
			title: "Push",
			slots: [S.ohp, S.bench2, S.inclineDb, S.lateral, S.ohExt],
		},
		{
			title: "Legs",
			slots: [S.squat2, S.legPress, S.curlLying, S.calfSeat, S.legRaise],
		},
	],
	6: [
		{ title: "Push A", slots: [S.bench, S.inclineDb, S.lateral, S.pushdown] },
		{ title: "Pull A", slots: [S.deadlift, S.pulldown, S.rowCable, S.curlDb] },
		{
			title: "Legs A",
			slots: [S.squat, S.legExt, S.curlSeated, S.calfStand, S.crunch],
		},
		{ title: "Push B", slots: [S.ohp, S.bench2, S.fly, S.lateral, S.ohExt] },
		{ title: "Pull B", slots: [S.rowBb, S.rowDb, S.facePull, S.curlHammer] },
		{
			title: "Legs B",
			slots: [S.squat2, S.rdl, S.legPress, S.curlLying, S.calfSeat, S.legRaise],
		},
	],
};

// Weekly direct-set targets in the build block, per build week (02 §1.2: start at 10–12 sets
// per muscle per week; ACSM 2026 ~10 sets [S]; ≥10 beats <5 [M–S]). Arms get fewer direct sets
// because pressing and pulling already count half a set each (fractional counting, §1.2);
// calves and abs are a maintenance dose (design choice).
export const BUILD_TARGETS: Record<Group, readonly number[]> = {
	chest: [10, 10, 12, 12],
	back: [10, 10, 12, 12],
	shoulders: [10, 10, 12, 12],
	quads: [10, 10, 12, 12],
	hamstrings: [10, 10, 12, 12],
	glutes: [0, 0, 0, 0],
	biceps: [6, 6, 6, 6],
	triceps: [6, 6, 6, 6],
	calves: [4, 4, 6, 6],
	abs: [4, 4, 6, 6],
};

// Ramp-in volume as a share of the first build week. About half the target in week 1 mirrors
// the default volume deload (sets −40–50 %, RPE ≤ 7; 02 §2.4, Bosquet et al. 2007 [M]); the
// climb to full volume over 2–3 weeks is a design choice aimed at limiting soreness.
export const RAMP_MULTIPLIERS: Record<2 | 3, readonly number[]> = {
	2: [0.5, 0.75],
	3: [0.5, 0.65, 0.8],
};

// Reps in reserve per week. Ramp-in: RPE 6–7 = 3–4 RIR (RIR-based RPE scale, Zourdos et al.
// 2016 [M]). Build: compounds 1–3 RIR, isolation 0–2 RIR (02 §1.1 proximity to failure); we
// stay at the conservative end. Squat/deadlift variants never below 2 RIR (02 §1.1, §8.2).
export const RAMP_RIR: Record<2 | 3, readonly number[]> = {
	2: [4, 3],
	3: [4, 4, 3],
};
export const BUILD_RIR_COMPOUND = [3, 2, 2, 2] as const;
export const BUILD_RIR_ISOLATION = [2, 2, 1, 1] as const;
export const SPINAL_MIN_RIR = 2;

// Deload week: volume deload, sets ×0.5, load ×0.95, RPE ≤ 7 (02 §2.4 and §8.4 DELOAD_FORMATS
// "VOLUME"); placed after the build because coaches deload every 4–6 weeks (Bell et al. 2023
// Delphi [W]; Rogerson et al. 2024 [W]).
export const DELOAD = {
	setsMultiplier: 0.5,
	loadMultiplier: 0.95,
	rir: 3,
} as const;

/** Most sets of one exercise in a session (design choice, keeps sessions varied). */
export const MAX_SETS_PER_SLOT = 5;

/**
 * Starting strength after a layoff, as a share of the old e1RM. Design choice, deliberately
 * conservative: 02 has no detraining figures, and the first sessions' logged RPE corrects
 * the estimate within a week or two (suggestions use logged e1RM once it exists).
 */
export function detrainFactor(monthsOff: number): number {
	const f = 1 - 0.025 * Math.max(0, monthsOff);
	return Math.min(0.95, Math.max(0.8, f));
}

export type Baseline = { weightKg: number; reps: number; rpe?: number | null };

export type ComebackInput = {
	daysPerWeek: number;
	rampWeeks: 2 | 3;
	monthsOff: number;
	/** YYYY-MM-DD */
	startDate: string;
	baselines: Partial<Record<MainLift, Baseline>>;
};

export type Phase = "ramp_in" | "build" | "deload";

export type PlannedExercise = {
	exerciseId: string;
	role: Role;
	sets: number;
	repMin: number;
	repMax: number;
	targetRir: number;
	restSeconds: number;
	warmup: boolean;
	supersetGroup: string | null;
	group: Group;
	synergists: Group[];
	lift: MainLift | null;
	loadType: LoadType;
	isolation: boolean;
	/** Week-1-style suggestion from the baseline (main lifts only); null = calibrate. */
	startLoadKg: number | null;
};

export type PlannedSession = {
	day: number;
	title: string;
	exercises: PlannedExercise[];
};

export type PlannedWeek = {
	week: number;
	phase: Phase;
	mesocycle: number;
	/** Multiplier applied to the load suggestion this week (deload 0.95). */
	loadMultiplier: number;
	sessions: PlannedSession[];
};

export type MesocyclePlan = {
	idx: number;
	phase: Phase;
	startWeek: number;
	weeks: number;
	rules: Record<string, unknown>;
};

export type ComebackPlan = {
	name: string;
	daysPerWeek: 3 | 4 | 5 | 6;
	mesocycles: MesocyclePlan[];
	weeks: PlannedWeek[];
	/** Estimated current e1RM per main lift from the baselines, kg. */
	startE1rm: Partial<Record<MainLift, number>>;
	rationale: string[];
};

const ROLE_ORDER: Record<Role, number> = {
	main: 0,
	secondary: 1,
	accessory: 2,
};

/**
 * Split `total` sets across slots: even shares, the remainder to main lifts first, then
 * secondary, then accessories (stable by session order). Slots that get 0 sit out that week.
 */
export function distribute(
	total: number,
	slots: readonly { role: Role }[],
	cap = MAX_SETS_PER_SLOT,
): number[] {
	const n = slots.length;
	if (n === 0 || total <= 0) return slots.map(() => 0);
	const base = Math.floor(total / n);
	let rem = total - base * n;
	const sets = slots.map(() => base);
	const order = slots
		.map((s, i) => ({ i, r: ROLE_ORDER[s.role] }))
		.sort((a, b) => a.r - b.r || a.i - b.i);
	for (const { i } of order) {
		if (rem <= 0) break;
		sets[i]++;
		rem--;
	}
	return sets.map((s) => Math.min(cap, s));
}

export function clampDays(days: number): 3 | 4 | 5 | 6 {
	const d = Math.round(days);
	return (d <= 3 ? 3 : d >= 6 ? 6 : d) as 3 | 4 | 5 | 6;
}

/** What compound accessories were stored with before they followed the lifter's settings. */
const OLD_ACCESSORY_COMPOUND_REST = 120;

// Ramp-in rests, seconds (design choice). The ramp-in is about half the volume at RPE 6–7
// (3–4 RIR), so sets end further from failure and recovery between them is quicker; about 2 min
// is enough for compounds at that effort. 02 §1.4's longer rests (3–5 min heavy compounds,
// 2–3 min other compounds, 1–2 min isolation) are for heavier, harder sets and apply again from
// the build on. Never longer than the lifter's own rest for that role.
export const RAMP_REST = {
	main: 120,
	secondary: 90,
	accessory: 90,
	isolation: 60,
} as const;

type RestKind = keyof typeof RAMP_REST;

const restKind = (role: Role, isolation: boolean): RestKind =>
	role === "accessory" ? (isolation ? "isolation" : "accessory") : role;

/**
 * Rest outside the ramp-in: the lifter's settings by role (02 §1.4). Accessories that aren't
 * isolation moves (rows, lunges, dips) rest like other compounds (2–3 min), as they do when
 * one is added during a workout.
 */
function normalRest(kind: RestKind, settings: GymSettings): number {
	if (kind === "main") return settings.rest.main;
	return kind === "isolation"
		? settings.rest.accessory
		: settings.rest.secondary;
}

/** Rest for a planned exercise in a week of this phase: shorter in the ramp-in, else normal. */
export function restFor(
	role: Role,
	isolation: boolean,
	phase: Phase,
	settings: GymSettings,
): number {
	const kind = restKind(role, isolation);
	const normal = normalRest(kind, settings);
	return phase === "ramp_in" ? Math.min(RAMP_REST[kind], normal) : normal;
}

/** Whether the programme plans an exercise as an isolation move, by exercise id. */
const SLOT_ISOLATION = new Map<string, boolean>(
	Object.values(S).map((s: Slot) => [s.ex, Boolean(s.isolation)]),
);

const plansIsolation = (exerciseId: string, mechanic?: string | null) =>
	SLOT_ISOLATION.get(exerciseId) ?? mechanic === "isolation";

type StoredRest = { exerciseId: string; role: Role; restSeconds: number };

/** Whether a stored rest is the default for the exercise and phase, so not set by hand. */
function isStockRest(
	item: StoredRest,
	isolation: boolean,
	phase: Phase,
): boolean {
	const kind = restKind(item.role, isolation);
	return (
		(kind === "accessory" &&
			item.restSeconds === OLD_ACCESSORY_COMPOUND_REST) ||
		item.restSeconds === normalRest(kind, DEFAULT_SETTINGS) ||
		item.restSeconds === restFor(item.role, isolation, phase, DEFAULT_SETTINGS)
	);
}

/**
 * The rest a stored programme item gets in its week's phase. Routines are stored per week with
 * the default rest for the role and phase, never with the lifter's settings, so a stored stock
 * rest becomes what the current settings give for that phase. Any other value was set by hand for
 * that exercise and stays, as does everything in routines outside a programme (no phase). A rest
 * set by hand to exactly the stock value can't be told apart: it follows the settings.
 */
export function plannedRest(
	item: StoredRest,
	phase: Phase | null,
	settings: GymSettings,
	mechanic?: string | null,
): number {
	if (!phase) return item.restSeconds;
	const isolation = plansIsolation(item.exerciseId, mechanic);
	return isStockRest(item, isolation, phase)
		? restFor(item.role, isolation, phase, settings)
		: item.restSeconds;
}

/**
 * The rest to store when another exercise takes a stored item's place: the new one's default, so
 * it still follows the settings, unless the old rest was set by hand.
 */
export function swappedRest(
	item: StoredRest & { mechanic?: string | null },
	to: { exerciseId: string; mechanic?: string | null },
	phase: Phase,
): number {
	const was = plansIsolation(item.exerciseId, item.mechanic);
	if (!isStockRest(item, was, phase)) return item.restSeconds;
	const isolation = plansIsolation(to.exerciseId, to.mechanic);
	return restFor(item.role, isolation, phase, DEFAULT_SETTINGS);
}

function rirFor(
	slot: Pick<Slot, "isolation" | "spinal">,
	phase: Phase,
	phaseWeek: number,
	rampWeeks: 2 | 3,
): number {
	let rir: number;
	if (phase === "ramp_in") rir = RAMP_RIR[rampWeeks][phaseWeek];
	else if (phase === "deload") rir = DELOAD.rir;
	else
		rir = slot.isolation
			? BUILD_RIR_ISOLATION[phaseWeek]
			: BUILD_RIR_COMPOUND[phaseWeek];
	return slot.spinal ? Math.max(SPINAL_MIN_RIR, rir) : rir;
}

/** Direct weekly targets for a programme week. */
function weekTargets(
	phase: Phase,
	phaseWeek: number,
	rampWeeks: 2 | 3,
): Record<Group, number> {
	const out = {} as Record<Group, number>;
	for (const g of Object.keys(BUILD_TARGETS) as Group[]) {
		const build = BUILD_TARGETS[g];
		if (phase === "ramp_in")
			out[g] = Math.round(build[0] * RAMP_MULTIPLIERS[rampWeeks][phaseWeek]);
		else if (phase === "deload")
			out[g] = Math.round(build[build.length - 1] * DELOAD.setsMultiplier);
		else out[g] = build[phaseWeek];
	}
	return out;
}

/** e1RM now, from a "recent best" entry and the layoff length. */
export function startingE1rm(
	baseline: Baseline | undefined,
	monthsOff: number,
): number | null {
	if (!baseline) return null;
	const then = e1rm(
		baseline.weightKg,
		baseline.reps,
		rirOf({ rpe: baseline.rpe ?? null }),
	);
	return then == null ? null : then * detrainFactor(monthsOff);
}

/** Load for reps at RIR from an e1RM (inverse Epley, 02 §8.1 load_for), rounded down. */
export function loadFromE1rm(
	e1rmKg: number,
	reps: number,
	rir: number,
	loadType: LoadType,
	settings: GymSettings,
	multiplier = 1,
): number {
	return roundLoad(
		e1rmKg * pctFor(reps, rir) * multiplier,
		loadType,
		settings,
		"down",
	);
}

/** What a programme week is built from: phase, direct-set targets and reps in reserve. */
export type WeekSpec = {
	week: number;
	phase: Phase;
	mesocycle: number;
	targets: Record<Group, number>;
	rirCompound: number;
	rirIsolation: number;
	loadMultiplier: number;
};

/** The comeback's week specs: ramp-in, 4-week build, deload. */
export function comebackSpecs(rampWeeks: 2 | 3): WeekSpec[] {
	const ramp: 2 | 3 = rampWeeks === 2 ? 2 : 3;
	const phases: { phase: Phase; weeks: number }[] = [
		{ phase: "ramp_in", weeks: ramp },
		{ phase: "build", weeks: BUILD_TARGETS.chest.length },
		{ phase: "deload", weeks: 1 },
	];
	const out: WeekSpec[] = [];
	let week = 1;
	phases.forEach(({ phase, weeks: n }, idx) => {
		for (let pw = 0; pw < n; pw++, week++) {
			const compound = rirFor({ isolation: false }, phase, pw, ramp);
			const isolation = rirFor({ isolation: true }, phase, pw, ramp);
			out.push({
				week,
				phase,
				mesocycle: idx,
				targets: weekTargets(phase, pw, ramp),
				rirCompound: compound,
				rirIsolation: isolation,
				loadMultiplier: phase === "deload" ? DELOAD.loadMultiplier : 1,
			});
		}
	});
	return out;
}

/**
 * One programme week from a template and a spec: each group's direct-set target is spread over
 * the slots that train it, across the week's sessions (distribute()).
 */
export function buildWeek(
	days: 3 | 4 | 5 | 6,
	spec: WeekSpec,
	startE1rm: Partial<Record<MainLift, number>>,
	settings: GymSettings,
): PlannedWeek {
	const template = TEMPLATES[days];
	const setsBySlot = new Map<string, number>();
	const groups = new Set(template.flatMap((s) => s.slots.map((x) => x.group)));
	for (const g of groups) {
		const refs: { key: string; role: Role }[] = [];
		template.forEach((s, si) => {
			s.slots.forEach((slot, xi) => {
				if (slot.group === g)
					refs.push({ key: `${si}:${xi}`, role: slot.role });
			});
		});
		const counts = distribute(spec.targets[g] ?? 0, refs);
		for (const [i, ref] of refs.entries()) setsBySlot.set(ref.key, counts[i]);
	}
	return {
		week: spec.week,
		phase: spec.phase,
		mesocycle: spec.mesocycle,
		loadMultiplier: spec.loadMultiplier,
		sessions: template.map((s, si) => ({
			day: si + 1,
			title: sessionTitle(s.title),
			exercises: s.slots.flatMap((slot, xi): PlannedExercise[] => {
				const sets = setsBySlot.get(`${si}:${xi}`) ?? 0;
				if (sets <= 0) return [];
				const raw = slot.isolation ? spec.rirIsolation : spec.rirCompound;
				const rir = slot.spinal ? Math.max(SPINAL_MIN_RIR, raw) : raw;
				const base = slot.lift ? startE1rm[slot.lift] : undefined;
				return [
					{
						exerciseId: slot.ex,
						role: slot.role,
						sets,
						repMin: slot.reps[0],
						repMax: slot.reps[1],
						targetRir: rir,
						// The stock rest; the lifter's settings apply when it is read (plannedRest).
						restSeconds: restFor(
							slot.role,
							Boolean(slot.isolation),
							spec.phase,
							DEFAULT_SETTINGS,
						),
						warmup: settings.warmups && slot.role !== "accessory",
						supersetGroup: slot.superset ?? null,
						group: slot.group,
						synergists: slot.syn ?? [],
						lift: slot.lift ?? null,
						loadType: slot.loadType,
						isolation: Boolean(slot.isolation),
						startLoadKg:
							base != null
								? loadFromE1rm(
										base,
										slot.reps[1],
										rir,
										slot.loadType,
										settings,
										spec.loadMultiplier,
									)
								: null,
					},
				];
			}),
		})),
	};
}

export function generateComeback(
	input: ComebackInput,
	settings: GymSettings,
): ComebackPlan {
	const days = clampDays(input.daysPerWeek);
	const ramp: 2 | 3 = input.rampWeeks === 2 ? 2 : 3;
	const template = TEMPLATES[days];
	const startE1rm: Partial<Record<MainLift, number>> = {};
	for (const lift of MAIN_LIFTS) {
		const est = startingE1rm(input.baselines[lift], input.monthsOff);
		if (est != null) startE1rm[lift] = est;
	}
	const specs = comebackSpecs(ramp);
	const mesocycles: MesocyclePlan[] = (
		["ramp_in", "build", "deload"] as const
	).map((phase, idx) => {
		const ws = specs.filter((w) => w.mesocycle === idx);
		return {
			idx,
			phase,
			startWeek: ws[0].week,
			weeks: ws.length,
			rules:
				phase === "ramp_in"
					? { volumeMultipliers: RAMP_MULTIPLIERS[ramp], rir: RAMP_RIR[ramp] }
					: phase === "build"
						? {
								targets: BUILD_TARGETS,
								rirCompound: BUILD_RIR_COMPOUND,
								rirIsolation: BUILD_RIR_ISOLATION,
							}
						: { ...DELOAD },
		};
	});
	const weeks = specs.map((spec) => buildWeek(days, spec, startE1rm, settings));

	const titles = template.map((s) => sessionTitle(s.title)).join(", ");
	const rampPcts = RAMP_MULTIPLIERS[ramp]
		.map((m) => `${Math.round(m * 100)} %`)
		.join(" → ");
	const detrainPct = Math.round(detrainFactor(input.monthsOff) * 100);
	const rationale = [
		tr({
			en: `${days} days a week: ${titles}. Every muscle at least twice a week; squat and bench twice, deadlift once (02 §1.3).`,
			sv: `${days} dagar i veckan: ${titles}. Varje muskel minst två gånger i veckan; knäböj och bänkpress två gånger, marklyft en gång (02 §1.3).`,
		}),
		tr({
			en: `Weeks 1–${ramp}: ramp-in at ${rampPcts} of the first build week's sets, RPE 6–7 (3–4 reps in reserve), to limit soreness (02 §2.4 volume deload format; ramp length is a design choice).`,
			sv: `Vecka 1–${ramp}: upptrappning med ${rampPcts} av setten i första uppbyggnadsveckan, RPE 6–7 (3–4 reps kvar), för att begränsa träningsvärken (02 §2.4 volymdeload; upptrappningens längd är ett designval).`,
		}),
		tr({
			en: `Weeks ${ramp + 1}–${ramp + 4}: build at 10 → 12 hard sets per muscle per week (02 §1.2), compounds 2–3 reps in reserve, isolation 1–2; squats and deadlifts never closer than 2 (02 §1.1).`,
			sv: `Vecka ${ramp + 1}–${ramp + 4}: uppbyggnad med 10 → 12 tunga set per muskel och vecka (02 §1.2), basövningar 2–3 reps kvar, isolering 1–2; knäböj och marklyft aldrig närmare än 2 (02 §1.1).`,
		}),
		tr({
			en: `Week ${ramp + 5}: deload, half the sets at 95 % load and RPE ≤ 7 (02 §2.4, §8.4).`,
			sv: `Vecka ${ramp + 5}: deload, halva setten på 95 % vikt och RPE ≤ 7 (02 §2.4, §8.4).`,
		}),
		tr({
			en: "Sets are counted per muscle: direct sets 1, synergist sets ½ (fractional counting, 02 §1.2).",
			sv: "Set räknas per muskel: direkta set 1, set för synergister ½ (delräkning, 02 §1.2).",
		}),
		tr({
			en: `Rest: 3 min on main lifts, 2½ min on other compounds, 1½ min on isolation (02 §1.4). Weeks 1–${ramp}: shorter, 2 min, 1½ min and 1 min, since sets stop 3–4 reps short of failure (design choice).`,
			sv: `Vila: 3 min på huvudlyften, 2½ min på övriga basövningar, 1½ min på isolering (02 §1.4). Vecka 1–${ramp}: kortare, 2 min, 1½ min och 1 min, eftersom seten slutar med 3–4 reps kvar (designval).`,
		}),
		Object.keys(startE1rm).length > 0
			? tr({
					en: `Starting loads: your recent best, reduced to ${detrainPct} % for ${input.monthsOff} months off (design choice, conservative), then the weight for the top of the rep range at the week's reps in reserve (02 §8.1). After your first sessions, suggestions come from what you log.`,
					sv: `Startvikter: ditt senaste bästa, sänkt till ${detrainPct} % för ${num(input.monthsOff)} månaders uppehåll (designval, försiktigt), sedan vikten för repintervallets topp vid veckans reps kvar (02 §8.1). Efter de första passen utgår förslagen från det du loggar.`,
				})
			: tr({
					en: "Starting loads: none entered, so the first session calibrates. Work up to a weight that feels like RPE 6–7 for the top of the rep range; later sessions suggest loads from what you log (02 §8.1).",
					sv: "Startvikter: inga angivna, så första passet kalibrerar. Arbeta upp dig till en vikt som känns som RPE 6–7 i toppen av repintervallet; senare pass föreslår vikter utifrån det du loggar (02 §8.1).",
				}),
	];

	return {
		name: "Comeback",
		daysPerWeek: days,
		mesocycles,
		weeks,
		startE1rm,
		rationale,
	};
}

/** Weekly hard sets per group: direct sets 1, synergists 0.5 (02 §1.2 fractional counting). */
export function weeklyGroupSets(week: PlannedWeek): Record<Group, number> {
	const out = Object.fromEntries(
		(Object.keys(BUILD_TARGETS) as Group[]).map((g) => [g, 0]),
	) as Record<Group, number>;
	for (const s of week.sessions)
		for (const ex of s.exercises) {
			out[ex.group] += ex.sets;
			for (const syn of ex.synergists) out[syn] += ex.sets * 0.5;
		}
	return out;
}

/** Direct sets per group in one session (02 §1.3 caps per-session volume at ~6–10). */
export function sessionGroupSets(s: PlannedSession): Record<string, number> {
	const out: Record<string, number> = {};
	for (const ex of s.exercises) out[ex.group] = (out[ex.group] ?? 0) + ex.sets;
	return out;
}
