// Muscle names follow the free-exercise-db dataset so seeded mappings need no translation.
export const MUSCLES = [
	"chest",
	"shoulders",
	"triceps",
	"biceps",
	"forearms",
	"lats",
	"middle back",
	"traps",
	"lower back",
	"neck",
	"abdominals",
	"quadriceps",
	"hamstrings",
	"glutes",
	"calves",
	"adductors",
	"abductors",
] as const;
export type Muscle = (typeof MUSCLES)[number];

export const LOWER_BODY: ReadonlySet<string> = new Set([
	"quadriceps",
	"hamstrings",
	"glutes",
	"calves",
	"adductors",
	"abductors",
]);

export function isMuscle(v: string): v is Muscle {
	return (MUSCLES as readonly string[]).includes(v);
}
