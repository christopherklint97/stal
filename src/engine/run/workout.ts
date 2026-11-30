// Names for planned runs on the watch (FIT workout names are short; most watches show ~15
// characters).
import type { PlannedRun } from "./plan.ts";

export function workoutName(
	run: Pick<PlannedRun, "type" | "minutes" | "steps">,
	step: number,
): string {
	switch (run.type) {
		case "walk_run":
			return `Walk-run ${step + 1}`;
		case "strides":
			return `Strides ${run.minutes}m`;
		case "quality": {
			const rep = run.steps.find((s) => s.kind === "repeat");
			const n = rep?.kind === "repeat" ? rep.times + 1 : 0;
			const hard = run.steps.find((s) => s.kind === "hard");
			const min =
				hard && hard.kind !== "repeat" ? Math.round(hard.seconds / 60) : 0;
			return n ? `Quality ${n}x${min}m` : `Quality ${run.minutes}m`;
		}
		case "long":
			return `Long ${run.minutes}m`;
		default:
			return `Easy ${run.minutes}m`;
	}
}
