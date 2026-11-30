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

/** Merge stored settings over the defaults (tolerates missing or older fields). */
export function withDefaults(stored: unknown): GymSettings {
	const s = (stored ?? {}) as Partial<GymSettings>;
	const num = (v: unknown, d: number) =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d;
	const plates =
		Array.isArray(s.plates) && s.plates.length > 0
			? s.plates
					.filter((p) => p && num(p.kg, 0) > 0)
					.map((p) => ({ kg: p.kg, pairs: Math.floor(num(p.pairs, 0)) }))
					.sort((a, b) => b.kg - a.kg)
			: DEFAULT_SETTINGS.plates;
	return {
		barKg: num(s.barKg, DEFAULT_SETTINGS.barKg),
		plates,
		dumbbellStepKg:
			num(s.dumbbellStepKg, DEFAULT_SETTINGS.dumbbellStepKg) ||
			DEFAULT_SETTINGS.dumbbellStepKg,
		machineStepKg:
			num(s.machineStepKg, DEFAULT_SETTINGS.machineStepKg) ||
			DEFAULT_SETTINGS.machineStepKg,
		cableStepKg:
			num(s.cableStepKg, DEFAULT_SETTINGS.cableStepKg) ||
			DEFAULT_SETTINGS.cableStepKg,
		rest: {
			main: num(s.rest?.main, DEFAULT_SETTINGS.rest.main),
			secondary: num(s.rest?.secondary, DEFAULT_SETTINGS.rest.secondary),
			accessory: num(s.rest?.accessory, DEFAULT_SETTINGS.rest.accessory),
		},
		warmups: typeof s.warmups === "boolean" ? s.warmups : true,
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
