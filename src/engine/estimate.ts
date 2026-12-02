// Starting loads for exercises with no history, from the lifter's own e1RMs on related lifts.
// Runs on the phone (session start, offline) and on the server, through prescriptionFor() in
// src/lib/workout.ts, so the logger, Today and the coach all see the same number.
//
// How it works:
// 1. Every exercise falls into a family by movement pattern (horizontal press, row, squat, ...):
//    from its name, primary muscles and mechanic, so custom exercises fit too (familyOf).
// 2. Within a family, each listed lift's e1RM is a typical fraction of the family's anchor
//    lift (RATIOS). Unlisted and custom exercises use a fraction by equipment (byLoad), at the
//    conservative end of the listed members; that fallback is only ever used for the target.
// 3. An estimate only moves within one family, from a listed lift on the same equipment, or
//    along a pair the table lists explicitly (`cross`: free barbell to dumbbells, cable or a
//    machine, never a machine or sled back to a free barbell). Nothing crosses families.
// 4. The best such lift the lifter has logged (a listed target first, then the most recent)
//    gives an e1RM × START_FACTOR × target ratio / source ratio, the factor capped at 1. The
//    load is also never above the source's own working load scaled the same way (capped at 1),
//    and it is picked for the target reps at RPE ≤ 7 (ESTIMATE_MIN_RIR).
// 5. Unilateral, explosive and Olympic lifts (NO_ESTIMATE) never take or give an estimate.
// 6. Nothing related logged: the lightest load the equipment makes (empty bar, lightest
//    dumbbell, first stack plate); bodyweight and band work stays reps only.
// The first logged session replaces the estimate: from then on normal progression runs on
// the logged e1RM (src/engine/progression.ts).
//
// Sources for the ratios. These are coaching rules of thumb, not measurements of this lifter:
// - Main barbell lifts: the proportions strength coaches use to spot imbalances, e.g. the
//   "ideal ratios" tables of Symmetric Strength and similar standards: incline ≈ 80 % of flat
//   bench, front squat ≈ 80–85 % of back squat, Romanian deadlift ≈ 70 % of deadlift.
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
	| "thrust"
	| "curl"
	| "triceps"
	| "raise"
	| "rear_delt"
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
/** RPE 6–7: at least 3 reps in reserve on an estimated load (RIR-based RPE, Zourdos 2016). */
export const ESTIMATE_MIN_RIR = 3;
/**
 * Reps to failure an e1RM may come from when it is only used to transfer to another lift. The
 * engine's own limit is 12 (src/engine/e1rm.ts); isolation lifts are often logged at 12–20
 * reps, where Epley reads a little high, which the START_FACTOR covers (design choice).
 */
export const TRANSFER_MAX_REPS = 20;

/**
 * Lifts too different from their family to share numbers: one side at a time (balance and
 * per-side loading), jumps and speed work, Olympic lifts. They start at the lightest load and
 * are never used as a source. English and Swedish.
 */
export const NO_ESTIMATE =
	/single[- ]?leg|one[- ]?leg|one[- ]?arm|pistol|split|jump|speed|kneeling|olympic|jerk|clean|snatch|enbens|enarms|hopp|knästående|\bryck|frivändning|\bstöt/i;

type FamilySpec = {
	/** e1RM of named exercises (free-exercise-db ids) as a fraction of the family anchor (= 1). */
	ratios: Record<string, number>;
	/** Unlisted and custom targets only: a fraction by equipment. */
	byLoad: Partial<Record<LoadType, number>>;
	/** Listed pairs that may cross equipment: source id → target ids (one direction only). */
	cross?: Record<string, readonly string[]>;
};

const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

/** The ratio table. The first entry of each family is its anchor. */
export const RATIOS: Record<Family, FamilySpec> = {
	// Horizontal press; anchor: barbell bench press.
	press_h: {
		ratios: {
			[BENCH]: 1,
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
		cross: {
			[BENCH]: [
				"Dumbbell_Bench_Press",
				"Incline_Dumbbell_Press",
				"Smith_Machine_Bench_Press",
				"Machine_Bench_Press",
				"Leverage_Chest_Press",
			],
			"Barbell_Incline_Bench_Press_-_Medium_Grip": ["Incline_Dumbbell_Press"],
		},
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
		cross: {
			Standing_Military_Press: [
				"Seated_Dumbbell_Press",
				"Dumbbell_Shoulder_Press",
				"Arnold_Dumbbell_Press",
				"Machine_Shoulder_Military_Press",
			],
			Barbell_Shoulder_Press: [
				"Seated_Dumbbell_Press",
				"Dumbbell_Shoulder_Press",
				"Arnold_Dumbbell_Press",
				"Machine_Shoulder_Military_Press",
			],
		},
	},
	// Horizontal pull; anchor: bent-over barbell row.
	row: {
		ratios: {
			Bent_Over_Barbell_Row: 1,
			"T-Bar_Row_with_Handle": 1,
			Seated_Cable_Rows: 0.9,
			"Bent_Over_Two-Dumbbell_Row": 0.35,
			Dumbbell_Incline_Row: 0.35,
		},
		byLoad: { barbell: 0.9, dumbbell: 0.35, machine: 0.85, cable: 0.85 },
		cross: {
			Bent_Over_Barbell_Row: [
				"Seated_Cable_Rows",
				"Bent_Over_Two-Dumbbell_Row",
				"Dumbbell_Incline_Row",
			],
			"T-Bar_Row_with_Handle": ["Seated_Cable_Rows"],
		},
	},
	// Vertical pull; anchor: lat pulldown (stack weight).
	pull_v: {
		ratios: {
			"Wide-Grip_Lat_Pulldown": 1,
			"Close-Grip_Front_Lat_Pulldown": 1,
		},
		byLoad: { cable: 0.9, machine: 0.9 },
	},
	// Squat pattern; anchor: back squat. Leg press sleds differ a lot: only ever estimated from
	// a back squat (capped at its load), never the other way.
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
		cross: {
			Barbell_Squat: [
				"Goblet_Squat",
				"Smith_Machine_Squat",
				"Hack_Squat",
				"Leg_Press",
			],
		},
	},
	// Hinge; anchor: conventional deadlift.
	hinge: {
		ratios: {
			Barbell_Deadlift: 1,
			Sumo_Deadlift: 1,
			Trap_Bar_Deadlift: 1,
			Romanian_Deadlift: 0.7,
			"Stiff-Legged_Barbell_Deadlift": 0.65,
			Good_Morning: 0.4,
		},
		byLoad: { barbell: 0.6, dumbbell: 0.25, machine: 0.6, cable: 0.3 },
		cross: { Barbell_Deadlift: ["Trap_Bar_Deadlift"] },
	},
	// Hip thrust and glute bridge: loads say little about a deadlift, so a family of their own.
	thrust: {
		ratios: { Barbell_Hip_Thrust: 1, Barbell_Glute_Bridge: 1 },
		byLoad: { barbell: 0.9, machine: 0.8 },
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
		cross: {
			Barbell_Curl: ["Hammer_Curls", "Dumbbell_Bicep_Curl"],
			"EZ-Bar_Curl": ["Hammer_Curls", "Dumbbell_Bicep_Curl"],
		},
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
	// Side-delt raises; anchor: dumbbell lateral raise (per dumbbell).
	raise: {
		ratios: { Side_Lateral_Raise: 1, Seated_Side_Lateral_Raise: 0.9 },
		byLoad: { dumbbell: 0.9, cable: 0.6, machine: 1.5 },
	},
	// Rear delts and upper back; anchor: dumbbell reverse fly (per dumbbell). A face pull's
	// stack weight is far from a dumbbell's, so they only feed lifts on their own equipment.
	rear_delt: {
		ratios: { Reverse_Flyes: 1, Face_Pull: 2 },
		byLoad: { dumbbell: 0.9, cable: 1.5, machine: 1.5 },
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

const FAMILY_OF_ID = new Map<string, Family>(
	(Object.entries(RATIOS) as [Family, FamilySpec][]).flatMap(([f, spec]) =>
		Object.keys(spec.ratios).map((id) => [id, f] as const),
	),
);

// Name keywords, English and Swedish, checked before muscles (a leg curl and a biceps curl
// share "curl"; a row and a pulldown both train the lats). Order matters: the first match wins.
const NAME_RULES: readonly [
	RegExp,
	Family | null | ((p: Set<string>) => Family | null),
][] = [
	// Assisted machines get easier as the stack goes up; upright rows and leg raises fit no
	// family here.
	[/assist|upright|uppdrag|leg ?raise|benlyft/i, null],
	[/calf|vad/i, "calf"],
	[/leg ?ext|benspark|knäspark/i, "leg_ext"],
	[
		/curl/i,
		(p) => (p.has("hamstrings") && !p.has("biceps") ? "leg_curl" : "curl"),
	],
	[/hip ?thrust|glute ?bridge|höftlyft|säteslyft/i, "thrust"],
	[/deadlift|\brdl\b|good ?morning|marklyft/i, "hinge"],
	[/squat|leg ?press|lunge|knäböj|benpress|utfall|hack/i, "squat"],
	[/pulldown|pull-?up|\bchin|latsdrag/i, "pull_v"],
	[/face ?pull|rear ?delt|reverse ?fl|bakre axel|omvänd flyes/i, "rear_delt"],
	[
		/row|rodd/i,
		(p) =>
			p.has("middle back") || p.has("lats") || p.size === 0 ? "row" : null,
	],
	[/lateral raise|laterals?\b.*raise|side raise|sidlyft/i, "raise"],
	// Front raises and other raises: no family.
	[/raise|framlyft/i, null],
	[
		/fly|flye|butterfly|crossover|pec ?deck/i,
		(p) => (p.has("shoulders") && !p.has("chest") ? "rear_delt" : "fly"),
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
	// Core work has no load to transfer.
	if (p.has("abdominals")) return null;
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
	if (p.has("glutes")) return iso ? null : "thrust";
	if (p.has("lower back")) return iso ? null : "hinge";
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

/**
 * A logged lift's current strength: e1RM (kg), when it was last done, and the heaviest working
 * load behind it (unknown for engine e1RMs and programme baselines).
 */
export type StrengthRef = {
	exerciseId: string;
	e1rm: number;
	at: number;
	kg?: number | null;
};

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
	/** Conservative e1RM for the target exercise, kg (START_FACTOR applied). */
	e1rm: number;
	fromId: string;
	/** The source lift's e1RM, kg. */
	fromE1rm: number;
	/** e1rm / fromE1rm, at most 1. */
	factor: number;
	/** Upper bound on the load: the source's working load × target/source ratio (≤ 1). */
	maxKg: number | null;
};

/**
 * The factor between a source and a target lift, or null when no estimate may move between
 * them: same family only, a listed source, same equipment or a listed cross pair.
 */
export function transferFactor(
	target: EstimateExercise,
	source: EstimateExercise,
): { factor: number; scale: number; listed: boolean } | null {
	if (source.id === target.id) return null;
	if (NO_ESTIMATE.test(target.name) || NO_ESTIMATE.test(source.name))
		return null;
	const tf = familyOf(target);
	if (!tf || familyOf(source) !== tf) return null;
	const spec = RATIOS[tf];
	const sRatio = spec.ratios[source.id];
	if (sRatio == null) return null;
	const tRatio = ratioOf(target, tf);
	if (!tRatio) return null;
	const sameKit = source.loadType === target.loadType;
	if (!sameKit && !spec.cross?.[source.id]?.includes(target.id)) return null;
	const scale = Math.min(1, tRatio.ratio / sRatio);
	return {
		factor: Math.min(1, (START_FACTOR * tRatio.ratio) / sRatio),
		scale,
		listed: tRatio.listed,
	};
}

/**
 * Estimate a starting e1RM for `target` from the lifter's logged lifts, or null when nothing
 * related is logged (or the exercise isn't loaded in kg, or is one NO_ESTIMATE names).
 */
export function estimateE1rm(
	target: EstimateExercise,
	refs: readonly (StrengthRef & { exercise: EstimateExercise })[],
): Estimate | null {
	if (target.loadType === "bodyweight" || target.loadType === "band")
		return null;
	let best: { est: Estimate; score: number[] } | null = null;
	for (const ref of refs) {
		if (!(ref.e1rm > 0)) continue;
		const t = transferFactor(target, ref.exercise);
		if (!t) continue;
		// Same equipment first, then the most recent.
		const score = [ref.exercise.loadType === target.loadType ? 0 : 1, -ref.at];
		if (!best || lexLess(score, best.score))
			best = {
				score,
				est: {
					e1rm: ref.e1rm * t.factor,
					fromId: ref.exerciseId,
					fromE1rm: ref.e1rm,
					factor: t.factor,
					maxKg: ref.kg != null && ref.kg > 0 ? ref.kg * t.scale : null,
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
	// Heaviest working load of a session.
	const top = (sets: readonly RefSet[]) =>
		sets
			.filter((s) => s.setType !== "warmup")
			.reduce<number | null>(
				(m, s) => (s.kg != null && s.kg > 0 ? Math.max(m ?? 0, s.kg) : m),
				null,
			);
	const out = new Map<string, StrengthRef>();
	for (const [id, xs] of Object.entries(src.exposures)) {
		const pts = xs
			.map((x) => ({ at: x.at, v: best(x.sets), kg: top(x.sets) }))
			.filter(
				(p): p is { at: number; v: number; kg: number | null } => p.v != null,
			);
		const e1rm = median3(pts.map((p) => p.v));
		const last = pts.at(-1);
		if (e1rm != null)
			out.set(id, {
				exerciseId: id,
				e1rm,
				at: last?.at ?? 0,
				kg: last?.kg ?? null,
			});
	}
	for (const [id, last] of Object.entries(src.lastSessions)) {
		if (out.has(id)) continue;
		const v = best(last.sets);
		if (v != null)
			out.set(id, { exerciseId: id, e1rm: v, at: last.at, kg: top(last.sets) });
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
