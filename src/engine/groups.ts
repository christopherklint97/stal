// Dataset muscles → the volume groups the programme counts (02 §1.2).
import type { Group } from "./comeback.ts";

export const GROUP_OF: Record<string, Group> = {
	chest: "chest",
	lats: "back",
	"middle back": "back",
	traps: "back",
	shoulders: "shoulders",
	quadriceps: "quads",
	hamstrings: "hamstrings",
	glutes: "glutes",
	biceps: "biceps",
	triceps: "triceps",
	calves: "calves",
	abdominals: "abs",
};

export const groupOf = (primary: readonly string[]): Group | null => {
	for (const m of primary) if (GROUP_OF[m]) return GROUP_OF[m];
	return null;
};

/** Volume groups an exercise counts for: primary muscles 1 set, secondary ½ (02 §1.2). */
export function groupWeights(
	primary: readonly string[],
	secondary: readonly string[],
): Map<Group, number> {
	const out = new Map<Group, number>();
	for (const m of primary) {
		const g = GROUP_OF[m];
		if (g) out.set(g, 1);
	}
	for (const m of secondary) {
		const g = GROUP_OF[m];
		if (g && !out.has(g)) out.set(g, 0.5);
	}
	return out;
}
