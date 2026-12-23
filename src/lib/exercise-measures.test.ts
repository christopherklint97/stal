// What an exercise's chart opens on, and what each measure reads from a workout.
import { describe, expect, test } from "bun:test";
import type { ExercisePoint } from "./api-types.ts";
import {
	firstMeasure,
	measured,
	measuresOf,
	weightsOf,
} from "./exercise-measures.ts";

const point = (day: number, p: Partial<ExercisePoint> = {}): ExercisePoint => ({
	sessionId: `s${day}`,
	at: day * 86_400_000,
	day,
	sets: 3,
	e1rm: null,
	rated: false,
	topKg: null,
	topReps: null,
	volumeKg: 0,
	reps: [],
	seconds: null,
	light: false,
	...p,
});
/** Three sets of `reps` with `kg`: an estimate only up to 12 reps. */
const lift = (day: number, kg: number, reps: number) =>
	point(day, {
		topKg: kg,
		topReps: reps,
		volumeKg: 3 * kg * reps,
		reps: [{ kg, reps }],
		e1rm: reps <= 12 ? kg * (1 + reps / 30) : null,
	});
const LIFT = { timed: false, bodyweight: false };
const first = (points: ExercisePoint[], kind = LIFT) =>
	firstMeasure(points, measuresOf(points, kind));

describe("what the chart opens on", () => {
	test("estimated 1RM when the workouts give one", () => {
		expect(first([lift(1, 60, 8), lift(3, 60, 10)])).toBe("e1rm");
	});

	test("the heaviest set when every set is high-rep", () => {
		const points = [lift(1, 20, 15), lift(3, 22.5, 15), lift(8, 22.5, 20)];
		expect(first(points)).toBe("topKg");
		expect(measured(points, "e1rm")).toEqual([]);
		expect(measured(points, "topKg").map((p) => p.value)).toEqual([
			20, 22.5, 22.5,
		]);
	});

	test("one stray estimate doesn't decide, nor do old ones", () => {
		const now = Array.from({ length: 8 }, (_, i) => lift(100 + i, 20, 15));
		expect(first([lift(1, 25, 10), ...now.slice(0, 5)])).toBe("topKg");
		const before = Array.from({ length: 20 }, (_, i) => lift(i, 25, 8));
		expect(first([...before, ...now])).toBe("topKg");
	});

	test("reps for bodyweight work, the hold for a hold, reps without weights", () => {
		const bodyweight = { timed: false, bodyweight: true };
		const alone = [point(1, { topKg: 0, reps: [{ kg: 0, reps: 8 }] })];
		expect(measuresOf(alone, bodyweight)).toEqual(["reps"]);
		expect(first(alone, bodyweight)).toBe("reps");
		const added = [point(1, { topKg: 10, reps: [{ kg: 10, reps: 5 }] })];
		expect(measuresOf(added, bodyweight)).toEqual(["reps", "added"]);
		expect(
			first([point(1, { seconds: 40 })], { timed: true, bodyweight: false }),
		).toBe("seconds");
		// A lift logged without its weight.
		expect(first([point(1, { reps: [{ kg: 0, reps: 12 }] })])).toBe("reps");
	});
});

test("reps at a weight: only workouts with that weight, the usual one first", () => {
	const points = [
		lift(1, 20, 12),
		lift(3, 22.5, 12),
		lift(8, 22.5, 14),
		point(10, {
			reps: [
				{ kg: 20, reps: 18 },
				{ kg: 22.5, reps: 15 },
			],
		}),
	];
	expect(weightsOf(points)).toEqual({ weights: [20, 22.5], usual: 22.5 });
	expect(measured(points, "reps", 22.5).map((p) => [p.day, p.value])).toEqual([
		[3, 12],
		[8, 14],
		[10, 15],
	]);
	// As usual as each other: the heavier.
	expect(weightsOf([lift(1, 20, 12), lift(3, 25, 12)]).usual).toBe(25);
	expect(weightsOf([])).toEqual({ weights: [], usual: 0 });
});
