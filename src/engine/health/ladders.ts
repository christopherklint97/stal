// Progression ladders per movement pattern and equipment level (research 05 §2.3): curated,
// global data, easiest rung first. Ids are free-exercise-db entries or the curated `stal-`
// seed (src/server/stal-exercises.ts). The plan generator works from these tables and never
// filters the library by category: the dataset files some strength moves under "stretching".
import {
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
};

type Ladder = Partial<Record<EquipLevel, Rung[]>>;

export const LADDERS: Record<Pattern, Ladder> = {
	squat: {
		none: [
			{ ex: "stal-sit-to-stand" },
			{ ex: "Bodyweight_Squat" },
			{ ex: "Bodyweight_Squat", tempo: "3-1-1" },
			{ ex: "Bodyweight_Squat", tempo: "pause" },
			{ ex: "Single-Leg_High_Box_Squat", uni: true, adv: true },
			{ ex: "stal-pistol-to-box", uni: true, adv: true },
		],
		bands: [{ ex: "Squats_-_With_Bands" }],
		db: [
			{ ex: "Goblet_Squat" },
			{ ex: "Dumbbell_Squat" },
			{ ex: "Front_Squats_With_Two_Kettlebells", needs: "kettlebell" },
		],
		gym: [{ ex: "Leg_Press" }, { ex: "Goblet_Squat" }, { ex: "Barbell_Squat" }],
	},
	hinge: {
		none: [
			{ ex: "stal-hip-hinge-drill" },
			{ ex: "Butt_Lift_Bridge", floor: true, supine: true },
			{ ex: "Single_Leg_Glute_Bridge", uni: true, floor: true, supine: true },
			{ ex: "stal-sofa-hip-thrust", floor: true, adv: true },
			{ ex: "stal-single-leg-hip-thrust", uni: true, floor: true, adv: true },
			{ ex: "stal-single-leg-rdl", uni: true, adv: true },
		],
		bands: [
			{ ex: "stal-banded-glute-bridge", floor: true, supine: true },
			{ ex: "Band_Good_Morning" },
			{ ex: "Band_Good_Morning_Pull_Through" },
			{ ex: "stal-band-rdl" },
		],
		db: [
			{ ex: "Stiff-Legged_Dumbbell_Deadlift" },
			{ ex: "stal-dumbbell-hip-thrust", floor: true },
			{ ex: "Kettlebell_One-Legged_Deadlift", uni: true },
			{ ex: "stal-kettlebell-swing", needs: "kettlebell" },
		],
		gym: [
			{ ex: "Romanian_Deadlift" },
			{ ex: "Barbell_Hip_Thrust", floor: true },
			{ ex: "Hyperextensions_Back_Extensions" },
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
			{ ex: "stal-band-chest-press" },
			{ ex: "stal-band-push-up", floor: true },
		],
		db: [{ ex: "Dumbbell_Floor_Press", floor: true, supine: true }],
		gym: [
			{ ex: "Leverage_Chest_Press" },
			{ ex: "Dumbbell_Bench_Press", supine: true },
			{ ex: "Incline_Dumbbell_Press" },
		],
	},
	pull: {
		none: [
			{ ex: "stal-prone-ytw", floor: true },
			{ ex: "stal-dead-hang", iso: true, needs: "pullup_bar" },
			{ ex: "Scapular_Pull-Up", needs: "pullup_bar" },
			{ ex: "stal-negative-chin-up", needs: "pullup_bar", adv: true },
			{ ex: "Chin-Up", needs: "pullup_bar", adv: true },
		],
		bands: [
			{ ex: "stal-seated-band-row", floor: true },
			{ ex: "Band_Pull_Apart" },
			{ ex: "stal-band-lat-pulldown" },
			{ ex: "stal-band-face-pull" },
		],
		db: [
			{ ex: "One-Arm_Dumbbell_Row", uni: true },
			{ ex: "Bent_Over_Two-Dumbbell_Row" },
		],
		gym: [
			{ ex: "Seated_Cable_Rows" },
			{ ex: "Wide-Grip_Lat_Pulldown" },
			{ ex: "Face_Pull" },
		],
	},
	lunge: {
		none: [
			{ ex: "stal-supported-split-squat", uni: true },
			{ ex: "stal-split-squat", uni: true },
			{ ex: "stal-reverse-lunge", uni: true },
			{ ex: "Step-up_with_Knee_Raise", uni: true, needs: "step" },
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
			{ ex: "Dumbbell_Step_Ups", uni: true },
			{ ex: "Dumbbell_Rear_Lunge", uni: true },
			{ ex: "Dumbbell_Lunges", uni: true },
			{ ex: "Split_Squat_with_Dumbbells", uni: true },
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
};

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
	};
}

export const rungAllowed = (r: Rung, f: LadderFilter) =>
	(!r.needs || f.items.includes(r.needs)) &&
	(f.floorOk || !r.floor) &&
	(f.jumpOk || !r.jump) &&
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
	const ok = rungs.filter((r) => rungAllowed(r, f));
	return ok.length > 0
		? ok
		: (STANDING[pattern] ?? []).filter((r) => rungAllowed(r, f));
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
};
