// Plate calculator and load rounding. Plates in kg (25/20/15/10/5/2.5/1.25), 20 kg bar.
import type { GymSettings, LoadType } from "./settings.ts";

/** Work in hundredths of a kg so 1.25 kg plates add up exactly. */
const U = 100;
const toU = (kg: number) => Math.round(kg * U);

export type PlateBreakdown = {
	/** Plates for ONE side, heaviest first. */
	perSide: number[];
	/** Total the plates and bar actually make. */
	achievedKg: number;
	/** Target minus achieved (0 when exact). */
	shortKg: number;
	/** Target is below the empty bar. */
	belowBar: boolean;
};

/**
 * Fewest plates per side that make `targetKg` exactly with the stock available; when no
 * exact load exists, the heaviest load below it. Depth-first search over plate counts,
 * heaviest plates first, so the first exact hit found is also near-minimal; with a gym's
 * 7 plate sizes this is instant.
 */
export function plateBreakdown(
	targetKg: number,
	settings: Pick<GymSettings, "barKg" | "plates">,
): PlateBreakdown {
	const bar = toU(settings.barKg);
	const target = toU(targetKg);
	if (target <= bar) {
		return {
			perSide: [],
			achievedKg: settings.barKg,
			shortKg: Math.max(0, (target - bar) / U),
			belowBar: target < bar,
		};
	}
	const side = Math.floor((target - bar) / 2);
	const stock = [...settings.plates]
		.filter((p) => p.pairs > 0 && p.kg > 0)
		.sort((a, b) => b.kg - a.kg)
		.map((p) => ({ u: toU(p.kg), n: p.pairs }));

	let best: { sum: number; plates: number[] } = { sum: 0, plates: [] };
	const chosen: number[] = [];
	let exactFound = false;
	const dfs = (i: number, remaining: number) => {
		if (exactFound) return;
		const sum = side - remaining;
		if (
			sum > best.sum ||
			(sum === best.sum && chosen.length < best.plates.length)
		) {
			best = { sum, plates: [...chosen] };
		}
		if (remaining === 0) {
			exactFound = true;
			return;
		}
		if (i >= stock.length) return;
		const { u, n } = stock[i];
		const most = Math.min(n, Math.floor(remaining / u));
		for (let k = most; k >= 0; k--) {
			for (let j = 0; j < k; j++) chosen.push(u);
			dfs(i + 1, remaining - k * u);
			for (let j = 0; j < k; j++) chosen.pop();
			if (exactFound) return;
		}
	};
	dfs(0, side);
	const achieved = bar + 2 * best.sum;
	return {
		perSide: best.plates.map((u) => u / U),
		achievedKg: achieved / U,
		shortKg: (target - achieved) / U,
		belowBar: false,
	};
}

/** Smallest load step for a type of equipment. */
export function loadStep(type: LoadType, settings: GymSettings): number {
	switch (type) {
		case "barbell": {
			const smallest = Math.min(
				...settings.plates.filter((p) => p.pairs > 0).map((p) => p.kg),
			);
			return Number.isFinite(smallest) ? smallest * 2 : 2.5;
		}
		case "dumbbell":
			return settings.dumbbellStepKg;
		case "machine":
			return settings.machineStepKg;
		case "cable":
			return settings.cableStepKg;
		default:
			return 0.5;
	}
}

/** Lightest load the equipment allows (empty bar, lightest dumbbell, first stack plate). */
export function minLoad(type: LoadType, settings: GymSettings): number {
	switch (type) {
		case "barbell":
			return settings.barKg;
		case "dumbbell":
		case "machine":
		case "cable":
			return loadStep(type, settings);
		default:
			return 0;
	}
}

/** Round a load to what the equipment can make. `down` never rounds up (for caps). */
export function roundLoad(
	kg: number,
	type: LoadType,
	settings: GymSettings,
	mode: "nearest" | "down" = "nearest",
): number {
	const step = loadStep(type, settings);
	const base = type === "barbell" ? settings.barKg : 0;
	const steps = (kg - base) / step;
	const n = mode === "down" ? Math.floor(steps + 1e-9) : Math.round(steps);
	const rounded = base + n * step;
	return Math.max(minLoad(type, settings), Math.round(rounded * 100) / 100);
}
