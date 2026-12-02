// Starting loads for exercises with no history, from the lifter's own e1RMs on related lifts.
// Runs on the phone (session start, offline) and on the server, through prescriptionFor() in
// src/lib/workout.ts, so the logger, Today and the coach all see the same number.
//
// How it works:
// 1. Every exercise falls into a family by movement pattern (horizontal press, row, squat, ...):
//    from its name, primary muscles and mechanic, so custom exercises fit too (familyOf).
// 2. Within a family, each lift's e1RM is a typical fraction of the family's anchor lift
//    (RATIOS). Unlisted and custom exercises use a fraction by equipment (BY_LOAD), at the
//    conservative end of the listed members.
// 3. A few families are linked to each other through their anchors (LINKS), e.g. overhead
//    press ≈ 0.65 × bench press. Compound lifts link both ways; isolation work only takes an
//    estimate from compounds, never the other way round.
// 4. The best related lift the lifter has logged (same family first, then same equipment, then
//    the most recent) gives an e1RM, scaled by the two ratios, then made conservative:
//    × START_FACTOR, and the load is picked for the target reps at RPE ≤ 7 (ESTIMATE_MIN_RIR).
// 5. Nothing related logged: the lightest load the equipment makes (empty bar, lightest
//    dumbbell, first stack plate); bodyweight and band work stays reps only.
// The first logged session replaces the estimate: from then on normal progression runs on
// the logged e1RM (src/engine/progression.ts).
//
// Sources for the ratios. These are coaching rules of thumb, not measurements of this lifter:
// - Main barbell lifts: the proportions strength coaches use to spot imbalances, e.g. the
//   "ideal ratios" tables of Symmetric Strength and similar standards: overhead press ≈ 60–65 %
//   of bench, incline ≈ 80 % of flat bench, front squat ≈ 80–85 % of back squat, deadlift
//   ≈ 115–120 % of squat, Romanian deadlift ≈ 70 % of deadlift, barbell row ≈ 75 % of bench.
// - Dumbbells are per dumbbell (the app's dumbbell step is per dumbbell): a pair usually moves
//   about 80 % of the barbell version, so each dumbbell ≈ 40 %; incline about a sixth less.
// - Machines, cables and isolation lifts vary with the machine's leverage and the pulley,
//   so those numbers are design choices at the light end and only a first guess.
// Every estimate is shown as one ("estimate from <lift>") and replaced after one session.

import type { LoadType } from "./settings.ts";

export type Family =
	| "press_h"
	| "press_v"
	| "row"
	| "pull_v"
	| "squat"
	| "hinge"
	| "curl"
	| "triceps"
	| "raise"
	| "fly"
	| "leg_ext"
	| "leg_curl"
	| "calf";

/** What the estimate needs to know about an exercise (ExerciseSummary fits). */
export type EstimateExercise = {
	id: string;
	name: string;
	loadType: LoadType;
	mechanic: string | null;
	primary: readonly string[];
};

/**
 * Below the comeback's detraining factor (0.85 at six months off, src/engine/comeback.ts): a
 * load moved across from another lift is less certain than the lifter's own recent best on the
 * lift itself (design choice).
 */
export const START_FACTOR = 0.8;
/** A link between two families is one more guess on top: a further 10 % off (design choice). */
export const LINK_FACTOR = 0.9;
/** RPE 6–7: at least 3 reps in reserve on an estimated load (RIR-based RPE, Zourdos 2016). */
export const ESTIMATE_MIN_RIR = 3;
/**
 * Reps to failure an e1RM may come from when it is only used to transfer to another lift. The
 * engine's own limit is 12 (src/engine/e1rm.ts); isolation lifts are often logged at 12–20
 * reps, where Epley reads a little high, which the START_FACTOR covers (design choice).
 */
export const TRANSFER_MAX_REPS = 20;

type FamilySpec = {
	/** e1RM of named exercises (free-exercise-db ids) as a fraction of the family anchor (= 1). */
	ratios: Record<string, number>;
	/** Unlisted and custom exercises: a fraction by equipment. */
	byLoad: Partial<Record<LoadType, number>>;
};

/** The ratio table. The first entry of each family is its anchor. */
export const RATIOS: Record<Family, FamilySpec> = {
	// Horizontal press; anchor: barbell bench press.
	press_h: {
		ratios: {
			"Barbell_Bench_Press_-_Medium_Grip": 1,
			"Barbell_Incline_Bench_Press_-_Medium_Grip": 0.8,
			Decline_Barbell_Bench_Press: 1,
			"Close-Grip_Barbell_Bench_Press": 0.9,
			Smith_Machine_Bench_Press: 0.9,
			Machine_Bench_Press: 0.85,
			Leverage_Chest_Press: 0.85,
			Dumbbell_Bench_Press: 0.4,
			Incline_Dumbbell_Press: 0.33,
		},
		byLoad: { barbell: 0.8, dumbbell: 0.33, machine: 0.8, cable: 0.3 },
	},
	// Vertical press; anchor: standing barbell overhead press.
	press_v: {
		ratios: {
			Standing_Military_Press: 1,
			Barbell_Shoulder_Press: 1,
			Machine_Shoulder_Military_Press: 0.9,
			Seated_Dumbbell_Press: 0.4,
			Dumbbell_Shoulder_Press: 0.4,
			Arnold_Dumbbell_Press: 0.35,
		},
		byLoad: { barbell: 0.9, dumbbell: 0.35, machine: 0.85, cable: 0.35 },
	},
	// Horizontal pull; anchor: bent-over barbell row.
	row: {
		ratios: {
			Bent_Over_Barbell_Row: 1,
			"T-Bar_Row_with_Handle": 1,
			Seated_Cable_Rows: 0.9,
			"One-Arm_Dumbbell_Row": 0.45,
			"Bent_Over_Two-Dumbbell_Row": 0.35,
			Dumbbell_Incline_Row: 0.35,
		},
		byLoad: { barbell: 0.9, dumbbell: 0.35, machine: 0.85, cable: 0.85 },
	},
	// Vertical pull; anchor: lat pulldown (stack weight).
	pull_v: {
		ratios: {
			"Wide-Grip_Lat_Pulldown": 1,
			"Close-Grip_Front_Lat_Pulldown": 1,
		},
		byLoad: { cable: 0.9, machine: 0.9 },
	},
	// Squat pattern; anchor: back squat. Leg press sleds differ a lot: kept low.
	squat: {
		ratios: {
			Barbell_Squat: 1,
			Front_Barbell_Squat: 0.8,
			Smith_Machine_Squat: 0.9,
			Hack_Squat: 0.9,
			Leg_Press: 1.5,
			Barbell_Lunge: 0.5,
			Goblet_Squat: 0.35,
			Dumbbell_Lunges: 0.25,
		},
		byLoad: { barbell: 0.8, dumbbell: 0.25, machine: 0.9, cable: 0.3 },
	},
	// Hinge; anchor: conventional deadlift.
	hinge: {
		ratios: {
			Barbell_Deadlift: 1,
			Sumo_Deadlift: 1,
			Trap_Bar_Deadlift: 1,
			Barbell_Hip_Thrust: 0.8,
			Romanian_Deadlift: 0.7,
			"Stiff-Legged_Barbell_Deadlift": 0.65,
			Good_Morning: 0.4,
		},
		byLoad: { barbell: 0.6, dumbbell: 0.25, machine: 0.6, cable: 0.3 },
	},
	// Biceps; anchor: barbell curl.
	curl: {
		ratios: {
			Barbell_Curl: 1,
			"EZ-Bar_Curl": 1,
			Preacher_Curl: 0.85,
			Hammer_Curls: 0.5,
			Dumbbell_Bicep_Curl: 0.45,
		},
		byLoad: { barbell: 0.85, dumbbell: 0.45, cable: 0.8, machine: 0.8 },
	},
	// Triceps isolation; anchor: straight-bar pushdown.
	triceps: {
		ratios: {
			Triceps_Pushdown: 1,
			"Triceps_Pushdown_-_Rope_Attachment": 0.85,
			Lying_Triceps_Press: 0.8,
			Cable_Rope_Overhead_Triceps_Extension: 0.75,
		},
		byLoad: { cable: 0.8, barbell: 0.75, machine: 0.8, dumbbell: 0.3 },
	},
	// Deltoid raises and face pulls; anchor: dumbbell lateral raise (per dumbbell).
	raise: {
		ratios: {
			Side_Lateral_Raise: 1,
			Reverse_Flyes: 0.8,
			Face_Pull: 1.8,
		},
		byLoad: { dumbbell: 0.9, cable: 0.6, machine: 1.5 },
	},
	// Chest fly; anchor: machine fly.
	fly: {
		ratios: { Butterfly: 1, Cable_Crossover: 0.4, Dumbbell_Flyes: 0.3 },
		byLoad: { machine: 0.9, cable: 0.4, dumbbell: 0.3 },
	},
	leg_ext: { ratios: { Leg_Extensions: 1 }, byLoad: { machine: 0.9 } },
	leg_curl: {
		ratios: { Seated_Leg_Curl: 1, Lying_Leg_Curls: 0.85 },
		byLoad: { machine: 0.85, cable: 0.4 },
	},
	calf: {
		ratios: { Standing_Calf_Raises: 1, Seated_Calf_Raise: 0.6 },
		byLoad: { machine: 0.6 },
	},
};

/**
 * Links between family anchors: anchor of `to` ≈ k × anchor of `from`. `both`: compounds, also
 * used the other way (k inverted). Isolation families only receive.
 */
export const LINKS: readonly {
	from: Family;
	to: Family;
	k: number;
	both?: boolean;
}[] = [
	{ from: "press_h", to: "press_v", k: 0.65, both: true },
	{ from: "press_h", to: "row", k: 0.75, both: true },
	{ from: "row", to: "pull_v", k: 1, both: true },
	{ from: "squat", to: "hinge", k: 1.15, both: true },
	{ from: "row", to: "curl", k: 0.5 },
	{ from: "pull_v", to: "curl", k: 0.45 },
	{ from: "press_h", to: "triceps", k: 0.4 },
	{ from: "press_v", to: "raise", k: 0.22 },
	{ from: "press_h", to: "fly", k: 0.5 },
	{ from: "squat", to: "leg_ext", k: 0.5 },
	{ from: "hinge", to: "leg_curl", k: 0.3 },
];

function linkK(from: Family, to: Family): number | null {
	for (const l of LINKS) {
		if (l.from === from && l.to === to) return l.k;
		if (l.both && l.from === to && l.to === from) return 1 / l.k;
	}
	return null;
}

const FAMILY_OF_ID = new Map<string, Family>(
	(Object.entries(RATIOS) as [Family, FamilySpec][]).flatMap(([f, spec]) =>
		Object.keys(spec.ratios).map((id) => [id, f] as const),
	),
);

// Name keywords, English and Swedish, checked before muscles (a leg curl and a biceps curl
// share "curl"; a row and a pulldown both train the lats).
const NAME_RULES: readonly [
	RegExp,
	Family | ((p: Set<string>) => Family | null),
][] = [
	[/calf|vad/i, "calf"],
	[/leg ?ext|benspark|knäspark/i, "leg_ext"],
	[
		/curl/i,
		(p) => (p.has("hamstrings") && !p.has("biceps") ? "leg_curl" : "curl"),
	],
	[/deadlift|\brdl\b|good ?morning|hip ?thrust|marklyft|höftlyft/i, "hinge"],
	[/squat|leg ?press|lunge|knäböj|benpress|utfall|hack/i, "squat"],
	[/pulldown|pull-?up|\bchin|latsdrag/i, "pull_v"],
	[
		/row|rodd/i,
		(p) =>
			p.has("middle back") || p.has("lats") || p.size === 0 ? "row" : "raise",
	],
	[/face ?pull|raise|sidlyft|framlyft/i, "raise"],
	[
		/fly|flye|butterfly|crossover|pec ?deck/i,
		(p) => (p.has("shoulders") && !p.has("chest") ? "raise" : "fly"),
	],
	[
		/push ?down|skull|kickback|triceps ?ext|french/i,
		(p) => (p.has("triceps") || p.size === 0 ? "triceps" : null),
	],
	[/overhead press|military|shoulder press|axelpress|militärpress/i, "press_v"],
	[/bench|chest press|bänkpress|bröstpress/i, "press_h"],
];

/** The movement family of an exercise, from the table, its name, then its muscles. */
export function familyOf(ex: EstimateExercise): Family | null {
	const listed = FAMILY_OF_ID.get(ex.id);
	if (listed) return listed;
	const p = new Set(ex.primary);
	// Assisted machines get easier as the stack goes up; core work has no load to transfer.
	if (/assist/i.test(ex.name) || p.has("abdominals")) return null;
	for (const [re, f] of NAME_RULES)
		if (re.test(ex.name)) return typeof f === "function" ? f(p) : f;
	const iso = ex.mechanic === "isolation";
	if (p.has("chest")) return iso ? "fly" : "press_h";
	if (p.has("triceps")) return iso ? "triceps" : "press_h";
	if (p.has("shoulders")) return iso ? "raise" : "press_v";
	if (p.has("biceps")) return "curl";
	if (p.has("lats")) return "pull_v";
	if (p.has("middle back")) return "row";
	if (p.has("quadriceps")) return iso ? "leg_ext" : "squat";
	if (p.has("hamstrings")) return iso ? "leg_curl" : "hinge";
	if (p.has("glutes") || p.has("lower back")) return iso ? null : "hinge";
	if (p.has("calves")) return "calf";
	return null;
}

/** e1RM as a fraction of the family anchor, and whether the table lists the exercise. */
export function ratioOf(
	ex: EstimateExercise,
	family: Family,
): { ratio: number; listed: boolean } | null {
	const spec = RATIOS[family];
	const listed = spec.ratios[ex.id];
	if (listed != null) return { ratio: listed, listed: true };
	const byLoad = spec.byLoad[ex.loadType];
	return byLoad == null ? null : { ratio: byLoad, listed: false };
}

/** A logged lift's current strength: e1RM (kg) and when it was last done. */
export type StrengthRef = { exerciseId: string; e1rm: number; at: number };

/** Epley up to TRANSFER_MAX_REPS reps to failure; null for sets that can't give one. */
export function transferE1rm(
	kg: number | null | undefined,
	reps: number | null | undefined,
	rir: number | null = null,
): number | null {
	if (kg == null || reps == null || !(kg > 0) || !(reps >= 1)) return null;
	const r = reps + Math.max(0, rir ?? 0);
	if (r > TRANSFER_MAX_REPS) return null;
	return r <= 1 ? kg : kg * (1 + r / 30);
}

export type Estimate = {
	/** Conservative e1RM for the target exercise, kg (START_FACTOR and links applied). */
	e1rm: number;
	fromId: string;
	/** The source lift's e1RM, kg. */
	fromE1rm: number;
	/** e1rm / fromE1rm. */
	factor: number;
	linked: boolean;
};

/**
 * Estimate a starting e1RM for `target` from the lifter's logged lifts, or null when nothing
 * related is logged (or the exercise isn't loaded in kg).
 */
export function estimateE1rm(
	target: EstimateExercise,
	refs: readonly (StrengthRef & { exercise: EstimateExercise })[],
): Estimate | null {
	if (target.loadType === "bodyweight" || target.loadType === "band")
		return null;
	const tf = familyOf(target);
	if (!tf) return null;
	const tRatio = ratioOf(target, tf);
	if (!tRatio) return null;
	let best: { est: Estimate; score: number[] } | null = null;
	for (const ref of refs) {
		if (ref.exerciseId === target.id || !(ref.e1rm > 0)) continue;
		const sf = familyOf(ref.exercise);
		if (!sf) continue;
		const sr = ratioOf(ref.exercise, sf);
		if (!sr) continue;
		const k = sf === tf ? 1 : linkK(sf, tf);
		if (k == null) continue;
		const linked = sf !== tf;
		const factor =
			(k * tRatio.ratio * START_FACTOR * (linked ? LINK_FACTOR : 1)) / sr.ratio;
		// Same family first, then same equipment, then a listed ratio, then the latest.
		const score = [
			linked ? 1 : 0,
			ref.exercise.loadType === target.loadType ? 0 : 1,
			sr.listed ? 0 : 1,
			-ref.at,
		];
		if (!best || lexLess(score, best.score))
			best = {
				score,
				est: {
					e1rm: ref.e1rm * factor,
					fromId: ref.exerciseId,
					fromE1rm: ref.e1rm,
					factor,
					linked,
				},
			};
	}
	return best?.est ?? null;
}

function lexLess(a: number[], b: number[]): boolean {
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
	return false;
}

/** Median of the last three session-best transfer e1RMs (oldest first), like smoothedE1rm. */
function median3(xs: readonly number[]): number | null {
	const last = xs.slice(-3).filter((v) => v > 0);
	if (last.length === 0) return null;
	const s = [...last].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

type RefSet = {
	setType: string;
	kg: number | null;
	reps: number | null;
	rir: number | null;
};

/**
 * Strength references from what the phone (or server) already has: per exercise the recent
 * exposures (preferred), else the last session's sets, else the engine's recent e1RMs, else
 * the programme's baseline.
 */
export function strengthRefs(src: {
	exposures: Record<string, readonly { at: number; sets: readonly RefSet[] }[]>;
	lastSessions: Record<string, { at: number; sets: readonly RefSet[] }>;
	recentE1rms: Record<string, readonly number[]>;
	/** Main-lift e1RMs from the programme setup (already reduced for time off). */
	baselines?: Record<string, number>;
}): StrengthRef[] {
	const best = (sets: readonly RefSet[]) =>
		sets
			.filter((s) => s.setType !== "warmup")
			.reduce<number | null>((m, s) => {
				const v = transferE1rm(s.kg, s.reps, s.rir);
				return v == null ? m : Math.max(m ?? 0, v);
			}, null);
	const out = new Map<string, StrengthRef>();
	for (const [id, xs] of Object.entries(src.exposures)) {
		const pts = xs
			.map((x) => ({ at: x.at, v: best(x.sets) }))
			.filter((p): p is { at: number; v: number } => p.v != null);
		const e1rm = median3(pts.map((p) => p.v));
		if (e1rm != null)
			out.set(id, { exerciseId: id, e1rm, at: pts.at(-1)?.at ?? 0 });
	}
	for (const [id, last] of Object.entries(src.lastSessions)) {
		if (out.has(id)) continue;
		const v = best(last.sets);
		if (v != null) out.set(id, { exerciseId: id, e1rm: v, at: last.at });
	}
	for (const [id, xs] of Object.entries(src.recentE1rms)) {
		if (out.has(id)) continue;
		const v = median3(xs);
		if (v != null) out.set(id, { exerciseId: id, e1rm: v, at: 0 });
	}
	for (const [id, v] of Object.entries(src.baselines ?? {}))
		if (!out.has(id) && v > 0) out.set(id, { exerciseId: id, e1rm: v, at: 0 });
	return [...out.values()];
}
