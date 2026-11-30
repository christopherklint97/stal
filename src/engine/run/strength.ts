// Runner strength: the lifting plan keeps a weekly dose of the work running needs (02 §3.3
// "Strength for runners"). The owner already lifts, so the engine only checks that every build
// week trains:
// - quads (squat or split squat, knee extension): reduced quad strength is a prospective risk
//   factor for patellofemoral pain [M];
// - hip abduction and extension: high eccentric hip-abduction strength was protective in novice
//   runners (Ramskov et al. 2015) [W–M]; hip and knee strengthening is first-line for PFP
//   (Collins et al. 2018) [S];
// - calves, straight-knee and bent-knee: the soleus is the main contributor to vertical support
//   in running (Dorn et al. 2012) [M, biomechanical]; 3×10–15 building up (02 §3.3) [W].
// What's missing is added as normal routine exercises through a `runner_strength` draft, so
// validate.ts checks it like any other plan change and the sets count in weekly volume.
import { tr } from "../text.ts";
import type { PlanItem, PlanSnapshot } from "../validate.ts";

export type Exposure =
	| "quad"
	| "hip_abduction"
	| "hip_extension"
	| "calf_straight"
	| "calf_bent";

export type RunnerAdd = {
	routineId: string;
	week: number;
	exerciseId: string;
	sets: number;
	repMin: number;
	repMax: number;
	targetRir: number;
};

/** Exercises that count for each exposure, and what the engine adds when none is planned. */
export const EXPOSURES: Record<
	Exposure,
	{ ids: readonly string[]; add: Omit<PlanItem, "id">; label: string }
> = {
	quad: {
		get label() {
			return tr({ en: "Quads", sv: "Framsida lår" });
		},
		ids: [
			"Barbell_Squat",
			"Front_Barbell_Squat",
			"Split_Squat_with_Dumbbells",
			"Leg_Extensions",
			"Leg_Press",
			"Goblet_Squat",
		],
		add: {
			exerciseId: "Split_Squat_with_Dumbbells",
			sets: 2,
			repMin: 8,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
		},
	},
	hip_abduction: {
		get label() {
			return tr({ en: "Hip abduction", sv: "Höftabduktion" });
		},
		ids: ["Thigh_Abductor", "Monster_Walk", "Side_Leg_Raises"],
		add: {
			exerciseId: "Thigh_Abductor",
			sets: 2,
			repMin: 12,
			repMax: 15,
			targetRir: 2,
			targetLoadKg: null,
		},
	},
	hip_extension: {
		get label() {
			return tr({ en: "Hip extension", sv: "Höftextension" });
		},
		ids: [
			"Barbell_Deadlift",
			"Romanian_Deadlift",
			"Barbell_Hip_Thrust",
			"Single_Leg_Glute_Bridge",
			"Barbell_Glute_Bridge",
		],
		add: {
			exerciseId: "Barbell_Hip_Thrust",
			sets: 2,
			repMin: 8,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
		},
	},
	calf_straight: {
		get label() {
			return tr({ en: "Calves, straight knee", sv: "Vader, rakt knä" });
		},
		ids: [
			"Standing_Calf_Raises",
			"Calf_Press_On_The_Leg_Press_Machine",
			"Smith_Machine_Calf_Raise",
			"Standing_Barbell_Calf_Raise",
			"Standing_Dumbbell_Calf_Raise",
			"Donkey_Calf_Raises",
			"Calf_Press",
		],
		add: {
			exerciseId: "Standing_Calf_Raises",
			sets: 2,
			repMin: 10,
			repMax: 15,
			targetRir: 1,
			targetLoadKg: null,
		},
	},
	calf_bent: {
		get label() {
			return tr({ en: "Calves, bent knee", sv: "Vader, böjt knä" });
		},
		ids: [
			"Seated_Calf_Raise",
			"Barbell_Seated_Calf_Raise",
			"Dumbbell_Seated_One-Leg_Calf_Raise",
		],
		add: {
			exerciseId: "Seated_Calf_Raise",
			sets: 2,
			repMin: 12,
			repMax: 15,
			targetRir: 1,
			targetLoadKg: null,
		},
	},
};

export const EXPOSURE_KEYS = Object.keys(EXPOSURES) as Exposure[];

const LOWER = new Set([
	"Barbell_Squat",
	"Barbell_Deadlift",
	"Romanian_Deadlift",
	"Leg_Press",
	"Leg_Extensions",
]);

/** Which exposures one week's sessions (plus what's done this week) cover. */
export function coverage(
	exerciseIds: readonly string[],
): Record<Exposure, boolean> {
	const ids = new Set(exerciseIds);
	return Object.fromEntries(
		EXPOSURE_KEYS.map((k) => [k, EXPOSURES[k].ids.some((id) => ids.has(id))]),
	) as Record<Exposure, boolean>;
}

/**
 * The additions that fill the gaps in every remaining build week: each missing exercise goes
 * into the week's lower-body session with the fewest exercises (no session gets the same
 * exercise twice). Ramp-in and deload weeks keep their planned volume (validate.ts).
 */
export function runnerAdditions(
	plan: PlanSnapshot,
	doneThisWeekIds: readonly string[] = [],
): RunnerAdd[] {
	const out: RunnerAdd[] = [];
	for (const w of plan.weeks) {
		if (w.phase !== "build" || w.deload || w.sessions.length === 0) continue;
		const ids = w.sessions.flatMap((s) => s.exercises.map((e) => e.exerciseId));
		const have = coverage(
			w.week === plan.currentWeek ? [...ids, ...doneThisWeekIds] : ids,
		);
		const lower = w.sessions.filter((s) =>
			s.exercises.some((e) => LOWER.has(e.exerciseId)),
		);
		const pool = lower.length ? lower : w.sessions;
		const size = new Map(pool.map((s) => [s.routineId, s.exercises.length]));
		for (const k of EXPOSURE_KEYS) {
			if (have[k]) continue;
			const add = EXPOSURES[k].add;
			const target = [...pool]
				.filter(
					(s) => !s.exercises.some((e) => e.exerciseId === add.exerciseId),
				)
				.sort(
					(a, b) =>
						(size.get(a.routineId) ?? 0) - (size.get(b.routineId) ?? 0) ||
						a.day - b.day,
				)[0];
			if (!target) continue;
			size.set(target.routineId, (size.get(target.routineId) ?? 0) + 1);
			out.push({
				routineId: target.routineId,
				week: w.week,
				exerciseId: add.exerciseId,
				sets: add.sets,
				repMin: add.repMin,
				repMax: add.repMax,
				targetRir: add.targetRir ?? 2,
			});
		}
	}
	return out;
}
