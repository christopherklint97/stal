// Gym equipment and defaults. The owner trains in a commercial gym: barbells, dumbbells,
// cables and machines; plates in kg; a 20 kg bar.

export type LoadType =
	| "barbell"
	| "dumbbell"
	| "machine"
	| "cable"
	| "bodyweight"
	| "band"
	| "other";

/**
 * Bodyweight work (dips, pull-ups, hanging leg raises): the kg logged is weight added on top
 * (a belt or vest), and none means bodyweight alone. One answer for the logger, the engine,
 * every screen that shows a set, the CSV and the coach.
 */
export const isBodyweightLoad = (
	exercise: { loadType?: string | null } | null | undefined,
): boolean => exercise?.loadType === "bodyweight";

/** Weight added to a bodyweight set, or null for bodyweight alone (0 counts as none). */
export const addedKg = (kg: number | null | undefined): number | null =>
	kg != null && kg > 0 ? kg : null;

export type PlateStock = { kg: number; pairs: number };

export type GymSettings = {
	barKg: number;
	/** Plates available, heaviest first; `pairs` = how many of each per side. */
	plates: PlateStock[];
	/** Dumbbells go up in this step (and start at it). */
	dumbbellStepKg: number;
	/** Weight-stack step on selectorised machines and cables. */
	machineStepKg: number;
	cableStepKg: number;
	/** Default rest by role, seconds (02 §1.4). */
	rest: { main: number; secondary: number; accessory: number };
	/** Generate warm-up sets for main lifts by default. */
	warmups: boolean;
};

export const DEFAULT_SETTINGS: GymSettings = {
	barKg: 20,
	plates: [25, 20, 15, 10, 5, 2.5, 1.25].map((kg) => ({ kg, pairs: 6 })),
	dumbbellStepKg: 2.5,
	machineStepKg: 5,
	cableStepKg: 2.5,
	// 02 §1.4: heavy compounds 3–5 min, other compounds 2–3 min, isolation 1–2 min.
	rest: { main: 180, secondary: 150, accessory: 90 },
	warmups: true,
};

/** Merge stored settings over `base` (tolerates missing or older fields). */
export function withDefaults(
	stored: unknown,
	base: GymSettings = DEFAULT_SETTINGS,
): GymSettings {
	const s = (stored ?? {}) as Partial<GymSettings>;
	const num = (v: unknown, d: number) =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d;
	const plates =
		Array.isArray(s.plates) && s.plates.length > 0
			? s.plates
					.filter((p) => p && num(p.kg, 0) > 0)
					.map((p) => ({ kg: p.kg, pairs: Math.floor(num(p.pairs, 0)) }))
					.sort((a, b) => b.kg - a.kg)
			: base.plates;
	return {
		barKg: num(s.barKg, base.barKg),
		plates,
		dumbbellStepKg:
			num(s.dumbbellStepKg, base.dumbbellStepKg) || base.dumbbellStepKg,
		machineStepKg:
			num(s.machineStepKg, base.machineStepKg) || base.machineStepKg,
		cableStepKg: num(s.cableStepKg, base.cableStepKg) || base.cableStepKg,
		rest: {
			main: num(s.rest?.main, base.rest.main),
			secondary: num(s.rest?.secondary, base.rest.secondary),
			accessory: num(s.rest?.accessory, base.rest.accessory),
		},
		warmups: typeof s.warmups === "boolean" ? s.warmups : base.warmups,
	};
}

/**
 * Health & energy users with nothing stored: shorter rests between sets and no warm-up sets,
 * since her own sessions are bodyweight, band and light dumbbell circuits.
 */
export const HEALTH_GYM_DEFAULTS: GymSettings = {
	...DEFAULT_SETTINGS,
	rest: { main: 90, secondary: 75, accessory: 60 },
	warmups: false,
};

/** Per-user switches that only hide parts of the app; nothing is deleted or re-planned. */
export type UiPrefs = { running: boolean; gym: boolean };

export const DEFAULT_UI: UiPrefs = { running: true, gym: true };

export function uiWithDefaults(stored: unknown): UiPrefs {
	const s = (stored ?? {}) as Partial<UiPrefs>;
	return {
		running: typeof s.running === "boolean" ? s.running : DEFAULT_UI.running,
		gym: typeof s.gym === "boolean" ? s.gym : DEFAULT_UI.gym,
	};
}

/**
 * How a load is entered and progressed for someone without the Health & energy plan or bands
 * set up: band work and strength moves the dataset doesn't list as "body only" stay kg × reps,
 * as they were before the library learned band and bodyweight loads.
 */
export function kgLoadType(
	loadType: LoadType,
	equipment: string | null,
): LoadType {
	if (loadType === "band") return "other";
	if (loadType === "bodyweight" && equipment !== "body only") return "other";
	return loadType;
}

/**
 * Map a dataset equipment label to how the load is entered and rounded. Strength moves with no
 * equipment listed are bodyweight (research 05 §2.4: otherwise the logger asks for kg on a split
 * squat).
 */
export function loadTypeOf(
	equipment: string | null | undefined,
	category?: string | null,
): LoadType {
	switch (equipment) {
		case "barbell":
		case "e-z curl bar":
			return "barbell";
		case "dumbbell":
		case "kettlebells":
			return "dumbbell";
		case "machine":
			return "machine";
		case "cable":
			return "cable";
		case "body only":
			return "bodyweight";
		case "bands":
			return "band";
		case null:
		case undefined:
			return category === "strength" ? "bodyweight" : "other";
		default:
			return "other";
	}
}
