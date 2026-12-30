// Names for planned runs on the watch (FIT workout names are short; most watches show ~15
// characters).
import { tr } from "../text.ts";
import type { PlannedRun } from "./plan.ts";

export function workoutName(
	run: Pick<PlannedRun, "type" | "minutes" | "steps" | "ladderStep">,
): string {
	switch (run.type) {
		case "walk_run": {
			const n = (run.ladderStep ?? 0) + 1;
			return tr({ en: `Walk-run ${n}`, sv: `Gå-spring ${n}` });
		}
		case "strides":
			return tr({
				en: `Strides ${run.minutes}m`,
				sv: `Stegringar ${run.minutes}m`,
			});
		case "quality": {
			const rep = run.steps.find((s) => s.kind === "repeat");
			const n = rep?.kind === "repeat" ? rep.times + 1 : 0;
			const hard = run.steps.find((s) => s.kind === "hard");
			const min =
				hard && hard.kind !== "repeat" ? Math.round(hard.seconds / 60) : 0;
			return n
				? tr({ en: `Quality ${n}x${min}m`, sv: `Kvalitet ${n}x${min}m` })
				: tr({ en: `Quality ${run.minutes}m`, sv: `Kvalitet ${run.minutes}m` });
		}
		case "long":
			return tr({ en: `Long ${run.minutes}m`, sv: `Långpass ${run.minutes}m` });
		default:
			return tr({ en: `Easy ${run.minutes}m`, sv: `Lugnt ${run.minutes}m` });
	}
}
