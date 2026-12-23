// What the exercise chart can show (src/components/exercise-chart.tsx): the measures an exercise
// has, the one to start with, and each workout's value in it.
import { round1 } from "#/engine/e1rm.ts";
import type { LiftPoint } from "#/engine/stats.ts";
import type { ExercisePoint } from "./api-types.ts";

export type Measure =
	"e1rm" | "topKg" | "added" | "volumeKg" | "reps" | "seconds";

/** One workout's value, with the workout it is from. */
export type MeasuredPoint = LiftPoint & { of: ExercisePoint };

/** The latest workouts, for what someone does with an exercise now. */
const LATEST = 8;

export function measuresOf(
	points: readonly ExercisePoint[],
	kind: { timed: boolean; bodyweight: boolean },
): Measure[] {
	if (kind.timed) return ["seconds"];
	if (kind.bodyweight)
		return points.some((p) => p.topKg) ? ["reps", "added"] : ["reps"];
	return ["e1rm", "topKg", "reps", "volumeKg"];
}

/** Each workout's value; workouts without one are left out. `kg`: the weight, for `reps`. */
export function measured(
	points: readonly ExercisePoint[],
	measure: Measure,
	kg = 0,
): MeasuredPoint[] {
	return points.flatMap((of) => {
		const value =
			measure === "e1rm"
				? of.e1rm != null
					? round1(of.e1rm)
					: null
				: measure === "reps"
					? (of.reps.find((r) => r.kg === kg)?.reps ?? null)
					: measure === "added"
						? of.topKg
						: of[measure];
		// A volume of 0 is a workout without weights, not a low point.
		return value == null || (measure === "volumeKg" && value === 0)
			? []
			: [
					{
						day: of.day,
						value,
						light: of.light,
						rated: measure === "e1rm" && of.rated,
						of,
					},
				];
	});
}

/**
 * The measure to open on: the first that has something to show. Estimated 1RM only when at least
 * half of the latest workouts gave one: an exercise done for 12 reps and more has none, or a
 * stray one that says little.
 */
export function firstMeasure(
	points: readonly ExercisePoint[],
	measures: readonly Measure[],
): Measure {
	const latest = points.slice(-LATEST);
	const enough = (m: Measure) =>
		m === "e1rm"
			? latest.filter((p) => p.e1rm != null).length * 2 >= latest.length
			: m === "reps"
				? points.some((p) => p.reps.length > 0)
				: measured(points, m).length > 0;
	return measures.find(enough) ?? measures[0];
}

/** Every weight used, lightest first, and the one done in most of the latest workouts. */
export function weightsOf(points: readonly ExercisePoint[]): {
	weights: number[];
	usual: number;
} {
	const weights = [
		...new Set(points.flatMap((p) => p.reps.map((r) => r.kg))),
	].sort((a, b) => a - b);
	const latest = points.filter((p) => p.reps.length > 0).slice(-LATEST);
	const times = (kg: number) =>
		latest.filter((p) => p.reps.some((r) => r.kg === kg)).length;
	return {
		weights,
		usual: weights.reduce(
			// The heavier of two just as usual.
			(best, kg) => (times(kg) >= times(best) ? kg : best),
			weights[0] ?? 0,
		),
	};
}
