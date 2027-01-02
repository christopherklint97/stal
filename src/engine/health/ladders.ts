// Progression ladders per movement pattern and equipment level (research 05 §2.3): curated,
// global data, easiest rung first. Ids are free-exercise-db entries or the curated `stal-`
// seed (src/server/stal-exercises.ts). The plan generator works from these tables and never
// filters the library by category: the dataset files some strength moves under "stretching".
import {
	type CanDo,
	type EquipLevel,
	type EquipmentItem,
	type HealthProfile,
	isPregnant,
} from "./profile.ts";

export const PATTERNS = [
	"squat",
	"hinge",
	"push",
	"pull",
	"lunge",
	"core",
	"carry",
	// The extra glute slot of "Legs and glutes first" (session.ts); only used with that focus.
	"glute",
	// Small extras on the gym's machines, with that focus and when the minutes allow.
	"abduct",
	"legcurl",
] as const;
export type Pattern = (typeof PATTERNS)[number];

export type Rung = {
	ex: string;
	/** Slow lowering (3-1-1) or a 2-s pause on the same exercise: an intermediate rung. */
	tempo?: "3-1-1" | "pause";
	/** One side at a time; reps are per side. */
	uni?: true;
	/** Held for time (seconds), not reps. */
	iso?: true;
	/** A carry: walked for time (seconds). */
	carry?: true;
	/** Needs getting down to the floor. */
	floor?: true;
	/** Lying on the back (swapped out in pregnancy). */
	supine?: true;
	jump?: true;
	/** Needs this piece of equipment beyond the level itself. */
	needs?: EquipmentItem;
	/** An advanced bodyweight rung, dropped when the next level up supplies harder work. */
	adv?: true;
	/**
	 * A variation between the basic movement and its dumbbell version. With dumbbells that fit,
	 * progress passes it by (`nextStep`); it stays on the ladder as an easier version to choose
	 * and so that what was logged on it still counts where it was. Without them it is a step.
	 * At the gym: another exercise for the same muscles, not a harder one.
	 */
	alt?: true;
	/**
	 * Gym rungs are different exercises, not harder versions of one another: she starts on `main`
	 * and stays on it, and the weight is what grows. The ones below are easier or simply other
	 * versions to swap to, the ones above are hers to ask for.
	 */
	main?: true;
	/**
	 * Gym sessions come in two versions that take turns: the second does this one instead. The hip
	 * thrust and the deadlift are in both, so that two lifts get heavier week by week.
	 */
	turn?: true;
	/**
	 * First weight at the gym, kg: [lightest, with the start test ticked]; per hand for dumbbells,
	 * the bar included for barbells. Cautious on purpose: the first time is for finding the weight.
	 */
	kg?: readonly [light: number, start: number];
	/** Kilos to the next weight, where the kind of load alone doesn't say. */
	step?: number;
	/** The empty bar is the lightest this gets. */
	bar?: true;
	/**
	 * A free barbell, last in its column and never where the plan is kept light (`noBarbell`):
	 * the empty bar is heavier than every careful start. With the start test ticked it is the
	 * lift of the version whose own exercise is `main` or `turn`, and that one is its lighter
	 * version; `swap`: only the user's to choose.
	 */
	barbell?: "main" | "turn" | "swap";
	/**
	 * Kilos at which the lighter version has clearly grown to the empty bar: about half as much
	 * again as the same effort on it (estimate.ts RATIOS; two dumbbells of 10 kg are the bar).
	 */
	ready?: number;
};

/** Gym barbells and the Smith machine: the plan never goes under the empty bar. */
export const BAR_KG = 20;

type Ladder = Partial<Record<EquipLevel, Rung[]>>;

/** The heavy lift for the glutes at the gym: their own slot with the focus, else a swap. */
const HIP_THRUST: Rung = {
	ex: "Barbell_Hip_Thrust",
	floor: true,
	supine: true,
	kg: [20, 20],
	step: 5,
	bar: true,
};

export const LADDERS: Record<Pattern, Ladder> = {
	squat: {
		none: [
			{ ex: "stal-sit-to-stand" },
			{ ex: "Bodyweight_Squat" },
			{ ex: "Bodyweight_Squat", tempo: "3-1-1", alt: true },
			{ ex: "Bodyweight_Squat", tempo: "pause", alt: true },
			{ ex: "Single-Leg_High_Box_Squat", uni: true, adv: true },
			{ ex: "stal-pistol-to-box", uni: true, adv: true },
		],
		bands: [{ ex: "Squats_-_With_Bands", alt: true }],
		db: [
			{ ex: "Goblet_Squat" },
			{ ex: "Dumbbell_Squat" },
			{ ex: "Front_Squats_With_Two_Kettlebells", needs: "kettlebell" },
		],
		gym: [
			{ ex: "Goblet_Squat", kg: [4, 10] },
			{ ex: "Leg_Press", main: true, kg: [15, 30], ready: 50 },
			{ ex: "Smith_Machine_Squat", kg: [20, 20], bar: true },
			{
				ex: "Barbell_Squat",
				barbell: "main",
				kg: [20, 20],
				step: 5,
				bar: true,
			},
		],
	},
	hinge: {
		none: [
			{ ex: "stal-hip-hinge-drill" },
			{ ex: "Butt_Lift_Bridge", floor: true, supine: true },
			{
				ex: "Single_Leg_Glute_Bridge",
				uni: true,
				floor: true,
				supine: true,
				alt: true,
			},
			{ ex: "stal-sofa-hip-thrust", floor: true, adv: true },
			{ ex: "stal-single-leg-hip-thrust", uni: true, floor: true, adv: true },
			{ ex: "stal-single-leg-rdl", uni: true, adv: true },
		],
		bands: [
			{ ex: "stal-banded-glute-bridge", floor: true, supine: true, alt: true },
			{ ex: "Band_Good_Morning", alt: true },
			{ ex: "Band_Good_Morning_Pull_Through", alt: true },
			{ ex: "stal-band-rdl", alt: true },
		],
		db: [
			{ ex: "Stiff-Legged_Dumbbell_Deadlift" },
			{ ex: "stal-dumbbell-hip-thrust", floor: true },
			{ ex: "Kettlebell_One-Legged_Deadlift", uni: true },
			{ ex: "stal-kettlebell-swing", needs: "kettlebell" },
		],
		gym: [
			{ ex: "Hyperextensions_Back_Extensions" },
			{ ...HIP_THRUST },
			// Lighter to begin with than the barbell, and the same movement as at home.
			{
				ex: "Stiff-Legged_Dumbbell_Deadlift",
				main: true,
				kg: [4, 8],
				ready: 12,
			},
			{ ex: "Romanian_Deadlift", barbell: "main", kg: [20, 20], bar: true },
		],
	},
	push: {
		none: [
			{ ex: "stal-wall-push-up" },
			{ ex: "Incline_Push-Up" },
			{ ex: "stal-knee-push-up", floor: true },
			{ ex: "Pushups", floor: true, adv: true },
			{ ex: "Push-Ups_With_Feet_Elevated", floor: true, adv: true },
		],
		bands: [
			{ ex: "stal-band-chest-press", alt: true },
			{ ex: "stal-band-push-up", floor: true, alt: true },
		],
		db: [{ ex: "Dumbbell_Floor_Press", floor: true, supine: true }],
		gym: [
			{ ex: "Incline_Dumbbell_Press", turn: true, kg: [2, 4], ready: 12 },
			{ ex: "Dumbbell_Bench_Press", supine: true, alt: true, kg: [2, 4] },
			{
				ex: "Leverage_Chest_Press",
				main: true,
				alt: true,
				kg: [5, 10],
				step: 2.5,
				ready: 25,
			},
			{
				ex: "Barbell_Incline_Bench_Press_-_Medium_Grip",
				barbell: "turn",
				supine: true,
				alt: true,
				kg: [20, 20],
				bar: true,
			},
			{
				ex: "Barbell_Bench_Press_-_Medium_Grip",
				barbell: "main",
				supine: true,
				alt: true,
				kg: [20, 20],
				bar: true,
			},
		],
	},
	pull: {
		none: [
			{ ex: "stal-prone-ytw", floor: true },
			{ ex: "stal-dead-hang", iso: true, needs: "pullup_bar", alt: true },
			{ ex: "Scapular_Pull-Up", needs: "pullup_bar", alt: true },
			{ ex: "stal-negative-chin-up", needs: "pullup_bar", adv: true },
			{ ex: "Chin-Up", needs: "pullup_bar", adv: true },
		],
		bands: [
			{ ex: "stal-seated-band-row", floor: true, alt: true },
			{ ex: "Band_Pull_Apart", alt: true },
			{ ex: "stal-band-lat-pulldown", alt: true },
			{ ex: "stal-band-face-pull", alt: true },
		],
		db: [
			{ ex: "One-Arm_Dumbbell_Row", uni: true },
			{ ex: "Bent_Over_Two-Dumbbell_Row" },
		],
		gym: [
			{ ex: "Face_Pull", kg: [5, 7.5] },
			{ ex: "Wide-Grip_Lat_Pulldown", turn: true, alt: true, kg: [7.5, 15] },
			{ ex: "Seated_Cable_Rows", main: true, alt: true, kg: [7.5, 15] },
			// The deadlift already loads the lower back, so this one is only a swap.
			{
				ex: "Bent_Over_Barbell_Row",
				barbell: "swap",
				alt: true,
				kg: [20, 20],
				bar: true,
			},
		],
	},
	lunge: {
		none: [
			{ ex: "stal-supported-split-squat", uni: true },
			{ ex: "stal-split-squat", uni: true },
			{ ex: "stal-reverse-lunge", uni: true },
			{ ex: "Step-up_with_Knee_Raise", uni: true, needs: "step", alt: true },
			{ ex: "Bodyweight_Walking_Lunge", uni: true, adv: true },
			{ ex: "stal-rear-foot-elevated-split-squat", uni: true, adv: true },
		],
		db: [
			{ ex: "Dumbbell_Step_Ups", uni: true, needs: "step" },
			{ ex: "Dumbbell_Rear_Lunge", uni: true },
			{ ex: "Dumbbell_Lunges", uni: true },
			{ ex: "Split_Squat_with_Dumbbells", uni: true },
		],
		gym: [
			{ ex: "Dumbbell_Step_Ups", uni: true, main: true, kg: [4, 6] },
			{ ex: "Dumbbell_Rear_Lunge", uni: true, kg: [4, 6] },
			{ ex: "Dumbbell_Lunges", uni: true, kg: [4, 6] },
			// The back foot on a bench: clearly harder than the others.
			{ ex: "Split_Squat_with_Dumbbells", uni: true, kg: [2, 4] },
		],
	},
	core: {
		none: [
			{ ex: "Dead_Bug", floor: true, supine: true },
			{ ex: "stal-bird-dog", floor: true },
			{ ex: "stal-knee-plank", floor: true, iso: true },
			{ ex: "Plank", floor: true, iso: true },
			{ ex: "stal-knee-side-plank", floor: true, iso: true },
			{ ex: "Side_Bridge", floor: true, iso: true },
			{ ex: "stal-bear-plank", floor: true, iso: true, adv: true },
		],
		bands: [{ ex: "stal-pallof-press" }],
		db: [{ ex: "Kettlebell_Halo" }],
	},
	carry: {
		none: [{ ex: "stal-bag-carry", carry: true }],
		db: [
			{ ex: "Farmers_Walk", carry: true },
			{ ex: "stal-suitcase-carry", carry: true },
			{ ex: "stal-goblet-carry", carry: true },
		],
		gym: [{ ex: "Farmers_Walk", carry: true }],
	},
	glute: {
		none: [
			{ ex: "Butt_Lift_Bridge", floor: true, supine: true },
			{
				ex: "Single_Leg_Glute_Bridge",
				uni: true,
				floor: true,
				supine: true,
				alt: true,
			},
			{ ex: "stal-sofa-hip-thrust", floor: true, adv: true },
			{ ex: "stal-single-leg-hip-thrust", uni: true, floor: true, adv: true },
		],
		bands: [
			{ ex: "stal-banded-glute-bridge", floor: true, supine: true, alt: true },
		],
		db: [
			{ ex: "stal-dumbbell-hip-thrust", floor: true },
			// Past her heaviest dumbbell, one leg at a time is the harder step.
			{ ex: "stal-single-leg-hip-thrust", uni: true, floor: true },
		],
		gym: [
			{ ex: "Butt_Lift_Bridge", floor: true, supine: true },
			{
				ex: "stal-hip-thrust-machine",
				supine: true,
				kg: [10, 20],
				step: 5,
			},
			{ ...HIP_THRUST, main: true },
		],
	},
	abduct: {
		gym: [
			{
				ex: "One-Legged_Cable_Kickback",
				uni: true,
				turn: true,
				kg: [2.5, 5],
			},
			{ ex: "Thigh_Abductor", main: true, alt: true, kg: [10, 20] },
		],
	},
	legcurl: {
		gym: [
			{ ex: "Lying_Leg_Curls", kg: [5, 15], step: 2.5 },
			{ ex: "Seated_Leg_Curl", main: true, alt: true, kg: [10, 20], step: 2.5 },
		],
	},
};

/** With the glute slot in the session, the hinge slot is the deadlift kind only. */
const GLUTE_IDS = new Set(
	Object.values(LADDERS.glute).flatMap((rs) => rs.map((r) => r.ex)),
);
export const isGluteExercise = (ex: string) => GLUTE_IDS.has(ex);

/** Legs and hips: 65+ starts one step easier here, and her own body is part of the load. */
const LOWER: ReadonlySet<Pattern> = new Set([
	"squat",
	"hinge",
	"lunge",
	"glute",
]);
export const isLower = (p: Pattern) => LOWER.has(p);

/**
 * Where a first dumbbell weight is looked for, kg per hand: the heaviest she has up to this.
 * Lifts that start with one dumbbell or from the hips take more than presses and lunges.
 */
const START_KG: Partial<Record<Pattern, number>> = {
	squat: 10,
	hinge: 10,
	glute: 10,
	pull: 10,
	carry: 10,
	push: 5,
	lunge: 5,
	core: 5,
};
const startMax = (p: Pattern) => START_KG[p] ?? START_KG_UNTESTED;
/** A movement she hasn't said she can do with weight starts at or under this. */
const START_KG_UNTESTED = 5;
/** Heavier than the start weight by more than this is no first dumbbell. */
const START_KG_OVER = 5;

/** The first weight on a dumbbell exercise, from her own list. */
export function startKg(
	pattern: Pattern,
	kg: readonly number[],
	tested: boolean,
): number {
	const cap = tested
		? startMax(pattern)
		: Math.min(startMax(pattern), START_KG_UNTESTED);
	const fits = kg.filter((k) => k <= cap);
	return fits.length > 0 ? Math.max(...fits) : Math.min(...kg);
}

/** Her lightest dumbbell is light enough to begin with (no list: she picks one herself). */
const dumbbellsFit = (pattern: Pattern, kg: readonly number[]) =>
	kg.length === 0 || Math.min(...kg) <= startMax(pattern) + START_KG_OVER;

/** Floor-free fallback when every rung of a pattern needs the floor (§5.2 q10). */
const STANDING: Partial<Record<Pattern, Rung[]>> = {
	core: [{ ex: "stal-single-leg-stand", iso: true }],
	pull: [{ ex: "Band_Pull_Apart" }],
};

/** Balance work (§1.4: three days a week at 65+, otherwise inside warm-ups). */
export const BALANCE: Rung[] = [
	{ ex: "stal-single-leg-stand", iso: true },
	{ ex: "stal-tandem-walk", iso: true },
];

/** 5–10 minute mobility routines (§2.3); two routines alternate through the week. */
export const MOBILITY: Rung[][] = [
	[
		{ ex: "Cat_Stretch", floor: true },
		{ ex: "Worlds_Greatest_Stretch" },
		{ ex: "stal-open-book", floor: true },
		{ ex: "Kneeling_Hip_Flexor", floor: true },
		{ ex: "Hamstring_Stretch" },
		{ ex: "Arm_Circles" },
	],
	[
		{ ex: "Standing_Hip_Circles" },
		{ ex: "stal-thread-the-needle", floor: true },
		{ ex: "stal-90-90-hip-switch", floor: true },
		{ ex: "Calf_Stretch_Hands_Against_Wall" },
		{ ex: "Chest_And_Front_Of_Shoulder_Stretch" },
		{ ex: "stal-deep-squat-hold" },
		{ ex: "Upper_Back_Stretch" },
	],
];

const ORDER: EquipLevel[] = ["none", "bands", "db"];

export type LadderFilter = {
	items: readonly EquipmentItem[];
	floorOk: boolean;
	jumpOk: boolean;
	/** Pregnancy: no lying on the back. */
	noSupine: boolean;
	/** Her dumbbells and kettlebells, kg. */
	kg?: readonly number[];
	/** "Legs and glutes first" is on: bridges and hip thrusts have their own slot. */
	glutes?: boolean;
	/** The plan is kept light, or something hurts: no free barbell. */
	noBarbell?: boolean;
};

/**
 * Her equipment and preferences as a ladder filter. Pregnancy decides the supine and jump rules
 * on its own, whatever the mode: light mode outranks it but must not lift its protections.
 */
export function filterOf(
	p: Pick<HealthProfile, "equipment" | "prefs" | "pregnancy">,
): LadderFilter {
	const pregnant = isPregnant(p);
	return {
		items: p.equipment.items,
		floorOk: p.prefs.floorOk,
		jumpOk: p.prefs.jumpOk && !pregnant,
		noSupine: pregnant,
		kg: [...p.equipment.dumbbellsKg, ...p.equipment.kettlebellsKg],
	};
}

export const rungAllowed = (r: Rung, f: LadderFilter) =>
	(!r.needs || f.items.includes(r.needs)) &&
	(f.floorOk || !r.floor) &&
	(f.jumpOk || !r.jump) &&
	!(f.noBarbell && r.barbell) &&
	!(f.noSupine && r.supine);

/**
 * The ladder a pattern uses at an equipment level. Home levels are cumulative (bands include
 * everything under "none"); advanced bodyweight rungs give way to the next level's work. The gym
 * has its own column, falling back to the dumbbell ladder where it has none.
 */
export function ladderFor(
	pattern: Pattern,
	level: EquipLevel,
	f: LadderFilter,
): Rung[] {
	const L = LADDERS[pattern];
	let rungs: Rung[];
	if (level === "gym" && L.gym) rungs = L.gym;
	else {
		const top = level === "gym" ? "db" : level;
		// The band column is band work: without bands it isn't hers, even at the dumbbell level.
		const levels = ORDER.slice(0, ORDER.indexOf(top) + 1).filter(
			(l) => l !== "bands" || f.items.includes("bands"),
		);
		rungs = [];
		for (const [i, lv] of levels.entries()) {
			const later = levels
				.slice(i + 1)
				.some((l) => (L[l] ?? []).some((r) => rungAllowed(r, f)));
			rungs.push(...(L[lv] ?? []).filter((r) => !(later && r.adv)));
		}
	}
	let ok = rungs.filter((r) => rungAllowed(r, f));
	if (f.glutes && pattern === "hinge")
		ok = ok.filter((r) => !isGluteExercise(r.ex));
	// The variations are only passed by when a dumbbell version she can begin with comes next.
	const db = new Set((L.db ?? []).map((r) => r.ex));
	const last = ok.findLastIndex((r) => db.has(r.ex));
	const passBy =
		level === "db" && last >= 0 && dumbbellsFit(pattern, f.kg ?? []);
	if (!passBy && !(level === "gym" && L.gym))
		ok = ok.map(({ alt: _, ...r }) => r);
	return ok.length > 0
		? ok
		: (STANDING[pattern] ?? []).filter((r) => rungAllowed(r, f));
}

/**
 * Where a gym slot with its own exercises starts: the main one, else the nearest version below it
 * that she can do; `second`: in the second of the two versions. -1: not such a slot (core and carry work as at home).
 */
export function gymStart(
	level: EquipLevel,
	ladder: readonly Rung[],
	second = false,
): number {
	if (level !== "gym" || !ladder.some((r) => r.kg)) return -1;
	const turn = second ? ladder.findIndex((r) => r.turn) : -1;
	const main = turn >= 0 ? turn : ladder.findIndex((r) => r.main);
	return main >= 0 ? main : ladder.findLastIndex((r) => r.kg);
}

/** The next step up from a rung (past the variations she doesn't need); none: past the end. */
export function nextStep(ladder: readonly Rung[], rank: number): number {
	let i = rank + 1;
	while (ladder[i]?.alt) i += 1;
	return i;
}

/** Whether "Harder version" has anything to offer: at the gym it is often only more weight. */
export function hasHarder(slot: string, exerciseId: string): boolean {
	const [pattern, level] = slot.split("@") as [Pattern, EquipLevel];
	const ladder = LADDERS[pattern]?.gym;
	if (level !== "gym" || !ladder) return true;
	const at = ladder.findIndex((r) => r.ex === exerciseId);
	return nextStep(ladder, at) < ladder.length;
}

/** The step below a rung. */
export function prevStep(ladder: readonly Rung[], rank: number): number {
	let i = rank - 1;
	while (i > 0 && ladder[i]?.alt) i -= 1;
	return Math.max(0, i);
}

/** Where a tick in the start test places a pattern: the dumbbell version, else the movement. */
const TESTED: Record<
	CanDo | "glute" | "carry",
	{ db?: string; home: Pick<Rung, "ex" | "tempo">[] }
> = {
	squat: {
		db: "Goblet_Squat",
		home: [{ ex: "Bodyweight_Squat", tempo: "3-1-1" }],
	},
	push: { db: "Dumbbell_Floor_Press", home: [{ ex: "stal-knee-push-up" }] },
	hinge: {
		db: "Stiff-Legged_Dumbbell_Deadlift",
		home: [{ ex: "Single_Leg_Glute_Bridge" }],
	},
	glute: {
		db: "stal-dumbbell-hip-thrust",
		home: [{ ex: "Single_Leg_Glute_Bridge" }],
	},
	lunge: { db: "Dumbbell_Rear_Lunge", home: [{ ex: "stal-reverse-lunge" }] },
	core: { home: [{ ex: "Plank" }] },
	pull: { db: "One-Arm_Dumbbell_Row", home: [] },
	carry: { db: "Farmers_Walk", home: [] },
};

/**
 * The single-leg bridge speaks for the deadlift, the hip thrust and the small hip and leg
 * machines; rowing 10 kg, for walking with it in the hand.
 */
export const passedTest = (
	pattern: Pattern,
	canDo: readonly CanDo[] | undefined,
) =>
	(canDo ?? []).some(
		(c) =>
			c === pattern ||
			(c === "hinge" &&
				(pattern === "glute" ||
					pattern === "abduct" ||
					pattern === "legcurl")) ||
			(c === "pull" && pattern === "carry"),
	);

/**
 * The rung a passed start test places her on, or -1 when her ladder has none of them. 65+ starts
 * one step easier on the legs and hips, as everywhere.
 */
export function testedRank(
	pattern: Pattern,
	level: EquipLevel,
	ladder: readonly Rung[],
	kg: readonly number[],
	older: boolean,
): number {
	const t = TESTED[pattern as keyof typeof TESTED];
	if (!t) return -1;
	let at =
		level === "gym" || dumbbellsFit(pattern, kg)
			? ladder.findIndex((r) => r.ex === t.db)
			: -1;
	for (const h of t.home)
		if (at < 0)
			at = ladder.findIndex((r) => r.ex === h.ex && r.tempo === h.tempo);
	return at > 0 && older && isLower(pattern) ? prevStep(ladder, at) : at;
}

/**
 * Where a pattern starts: the rung her answers give (`from`), or the one her tick gives if that
 * is higher. "Legs and glutes first" splits the hinge ladder in two, and the split may not move
 * anybody up: the start is found on the whole ladder, then on hers it is that step or the
 * nearest one below it that is left.
 */
export function startOn(
	pattern: Pattern,
	level: EquipLevel,
	f: LadderFilter,
	from: number,
	test: { older: boolean } | null,
): number {
	const ladder = ladderFor(pattern, level, f);
	const split = f.glutes && (pattern === "hinge" || pattern === "glute");
	const whole = split
		? ladderFor("hinge", level, { ...f, glutes: false })
		: ladder;
	const down = (ref: readonly Rung[], rank: number) => {
		for (let i = Math.min(rank, ref.length - 1); i >= 0; i--) {
			const at = ladder.findIndex(
				(r) => r.ex === ref[i]?.ex && r.tempo === ref[i]?.tempo,
			);
			if (at >= 0) return at;
		}
		return 0;
	};
	const own = pattern === "glute" ? ladder : whole;
	const tested = test
		? testedRank(pattern, level, own, f.kg ?? [], test.older)
		: -1;
	return Math.max(down(whole, from), tested < 0 ? 0 : down(own, tested));
}

/** Every exercise id the ladders, balance and mobility lists use (for the seed test). */
export function ladderExerciseIds(): string[] {
	const ids = new Set<string>();
	for (const l of Object.values(LADDERS))
		for (const rs of Object.values(l)) for (const r of rs ?? []) ids.add(r.ex);
	for (const r of [
		...BALANCE,
		...MOBILITY.flat(),
		...Object.values(STANDING).flat(),
	])
		ids.add(r.ex);
	return [...ids];
}

/** Body regions whose pain flag holds back a pattern (amber: no advances; red: left out). */
export const PATTERN_REGIONS: Record<Pattern, readonly string[]> = {
	squat: ["knee", "hip", "whole_body"],
	lunge: ["knee", "hip", "ankle", "whole_body"],
	hinge: ["back", "hip", "whole_body"],
	push: ["shoulder", "elbow", "wrist", "whole_body"],
	pull: ["shoulder", "elbow", "wrist", "neck", "whole_body"],
	core: ["back", "whole_body"],
	carry: ["back", "wrist", "whole_body"],
	glute: ["back", "hip", "whole_body"],
	abduct: ["hip", "whole_body"],
	legcurl: ["knee", "whole_body"],
};
