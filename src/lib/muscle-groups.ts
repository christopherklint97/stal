// Dataset muscles → the volume groups the programme counts (02 §1.2).
import type { Group } from "#/engine/comeback.ts";

const GROUP_OF: Record<string, Group> = {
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
