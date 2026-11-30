// Fixes for a plateaued lift (02 §2.2, engine spec §8.4 plateau → fixes). In order: a deload
// first if there hasn't been one for 4+ weeks (fatigue can mask fitness, 02 §2.3); then a
// rep-range change (Schoenfeld et al. 2017: loading ranges are interchangeable for hypertrophy
// [M], so moving range is a free novelty stimulus); a close variation (Kassiano et al. 2022
// [M–S]: rotating exercises within a muscle supports growth); or ±2 weekly sets for the group
// (volume dose-response, 02 §1.2). Each fix maps onto a draft the validator checks.
import { type Group, MAIN_LIFT_EXERCISE } from "./comeback.ts";
import type { DraftPayload, PlanItem } from "./validate.ts";
import { boundsOf, STEP } from "./volume.ts";

/** Close variations per lift (dataset ids), first is the default suggestion. */
export const VARIANTS: Record<string, readonly string[]> = {
	[MAIN_LIFT_EXERCISE.squat]: [
		"Front_Squat_Clean_Grip",
		"Box_Squat",
		"Hack_Squat",
	],
	[MAIN_LIFT_EXERCISE.bench]: [
		"Close-Grip_Barbell_Bench_Press",
		"Dumbbell_Bench_Press",
		"Floor_Press",
	],
	[MAIN_LIFT_EXERCISE.deadlift]: [
		"Sumo_Deadlift",
		"Deficit_Deadlift",
		"Romanian_Deadlift_from_Deficit",
	],
	[MAIN_LIFT_EXERCISE.ohp]: [
		"Seated_Barbell_Military_Press",
		"Push_Press",
		"Seated_Dumbbell_Press",
	],
};

/** Weeks since the last deload after which a plateau suggests a deload before anything else. */
export const DELOAD_FIRST_WEEKS = 4;

export type PlateauFix =
	| { code: "deload_first" }
	| {
			code: "rep_range";
			from: [number, number];
			to: [number, number];
			draft: DraftPayload;
	  }
	| { code: "variation"; to: string; draft: DraftPayload }
	| { code: "volume"; group: Group; delta: number; draft: DraftPayload };

/** New rep range: heavy ranges move up, light ranges move down (design choice). */
export function nextRepRange(
	[min, max]: [number, number],
	isolation: boolean,
): [number, number] {
	if (max <= 6) return [6, 10];
	if (isolation) return min >= 12 ? [8, 12] : [12, 15];
	return min >= 8 ? [4, 6] : [8, 12];
}

export function plateauFixes(input: {
	exerciseId: string;
	item: PlanItem;
	isolation: boolean;
	group: Group | null;
	/** Current weekly direct-set target (or planned sets) for the group. */
	groupSets: number | null;
	weeksSinceDeload: number | null;
	/** Variation ids that exist in the catalogue and aren't archived. */
	available: (id: string) => boolean;
}): PlateauFix[] {
	const fixes: PlateauFix[] = [];
	if (
		input.weeksSinceDeload == null ||
		input.weeksSinceDeload >= DELOAD_FIRST_WEEKS
	)
		fixes.push({ code: "deload_first" });

	const from: [number, number] = [input.item.repMin, input.item.repMax];
	const to = nextRepRange(from, input.isolation);
	fixes.push({
		code: "rep_range",
		from,
		to,
		draft: {
			kind: "tweak_exercise",
			exerciseId: input.exerciseId,
			changes: { repMin: to[0], repMax: to[1] },
		},
	});

	const variant = (VARIANTS[input.exerciseId] ?? []).find(input.available);
	if (variant)
		fixes.push({
			code: "variation",
			to: variant,
			draft: {
				kind: "swap_exercise",
				fromExerciseId: input.exerciseId,
				toExerciseId: variant,
			},
		});

	if (input.group && input.groupSets != null) {
		const [, hi] = boundsOf(input.group);
		// Add a set per session where there's room (≈ +2 a week at 2 sessions), else trim one.
		const delta =
			input.groupSets + STEP <= hi && input.item.sets < 5
				? 1
				: input.item.sets > 1
					? -1
					: 0;
		if (delta !== 0)
			fixes.push({
				code: "volume",
				group: input.group,
				delta,
				draft: {
					kind: "tweak_exercise",
					exerciseId: input.exerciseId,
					changes: { sets: input.item.sets + delta },
				},
			});
	}
	return fixes;
}
