// Warm-up ramp generated from the first working weight.
// Research: 02-training-science §1.5 (ramp formula) and engine spec §8.3. The exact ramp is a
// coaching model [W] (Haff & Triplett 2016; Rippetoe 2011; Wendler 2011); specific warm-up sets
// improve the work that follows (Abad et al. 2011; Ribeiro et al. 2014) [W–M].
import { e1rm } from "./e1rm.ts";
import { minLoad, roundLoad } from "./plates.ts";
import type { GymSettings, LoadType } from "./settings.ts";

/** §8.3 STEPS: (% of working weight, reps). Reps fall as load rises; ≤ 5 reps above 60 %. */
export const STEPS: ReadonlyArray<readonly [number, number]> = [
	[0.4, 5],
	[0.55, 4],
	[0.7, 3],
	[0.8, 2],
	[0.9, 1],
];

export type WarmupInput = {
	/** First working-set load, kg. */
	workingKg: number;
	workingReps: number;
	loadType: LoadType;
	mechanic: "compound" | "isolation" | null;
	lowerBody: boolean;
	/** First exercise of the session: general warm-up + a longer empty-bar set. */
	firstOfSession: boolean;
	/** First exercise for this muscle today (later ones need 0–1 ramp sets). */
	firstForMuscle: boolean;
	/** Current e1RM, if known; decides whether the 90 % step is needed. */
	e1rmKg?: number | null;
};

export type WarmupSet = { weightKg: number; reps: number; pct: number | null };
export type WarmupPlan = { general: boolean; sets: WarmupSet[] };

/** n items from `list`, spread evenly and always including the last (heaviest). */
export function evenlySpaced<T>(list: readonly T[], n: number): T[] {
	const L = list.length;
	if (n >= L) return [...list];
	if (n <= 0) return [];
	const out: T[] = [];
	for (let i = 0; i < n; i++) {
		const idx = Math.round(((i + 1) * L) / n) - 1;
		const item = list[Math.min(L - 1, Math.max(0, idx))];
		if (out[out.length - 1] !== item) out.push(item);
	}
	return out;
}

export function warmupPlan(
	input: WarmupInput,
	settings: GymSettings,
): WarmupPlan {
	const W = input.workingKg;
	const round = (kg: number) => roundLoad(kg, input.loadType, settings);
	const plan: WarmupPlan = { general: input.firstOfSession, sets: [] };
	if (!(W > 0)) return plan;

	// §1.5 rule 5: an already-warm muscle gets at most one set (~60 % × 4) on compounds.
	if (!input.firstForMuscle) {
		if (input.mechanic !== "isolation") {
			const load = round(0.6 * W);
			if (load < W) plan.sets.push({ weightKg: load, reps: 4, pct: 0.6 });
		}
		return plan;
	}
	// §1.5 rule 6: isolation lifts get one set of 10–12 at ~50 %.
	if (input.mechanic === "isolation") {
		const load = round(0.5 * W);
		if (load < W) plan.sets.push({ weightKg: load, reps: 10, pct: 0.5 });
		return plan;
	}

	const B = minLoad(input.loadType, settings);
	// §1.5 rule 2: step 20 kg lower body, 15 kg upper body barbell; 25 % of W otherwise.
	const step =
		input.loadType === "barbell" ? (input.lowerBody ? 20 : 15) : 0.25 * W;
	const n = Math.min(5, Math.max(1, Math.ceil((W - B) / step)));
	// §1.5 rule 3: the 90 % step only if working reps ≤ 3 or W ≥ ~85 % of e1RM.
	const max = input.e1rmKg ?? e1rm(W, input.workingReps) ?? W;
	const allowed = STEPS.filter(
		([pct]) => !(pct === 0.9 && input.workingReps > 3 && W < 0.85 * max),
	);
	const chosen = evenlySpaced(allowed, n);
	if (input.loadType === "barbell" && B < W) {
		plan.sets.push({
			weightKg: B,
			reps: input.firstOfSession ? 8 : 5,
			pct: null,
		});
	}
	for (const [pct, reps] of chosen) {
		const load = round(Math.max(B, pct * W));
		if (load > B && load < W) plan.sets.push({ weightKg: load, reps, pct });
	}
	// Dedupe consecutive equal loads (rounding can merge steps); keep the later, lower-rep one.
	plan.sets = plan.sets.filter(
		(s, i, all) => i === all.length - 1 || all[i + 1].weightKg !== s.weightKg,
	);
	return plan;
}
