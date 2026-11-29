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

/** Reps for a warm-up at `pct` of the working weight: those of the nearest STEPS entry. */
export function repsAt(pct: number): number {
	let best = STEPS[0];
	for (const step of STEPS)
		if (Math.abs(step[0] - pct) < Math.abs(best[0] - pct)) best = step;
	return best[1];
}

/** No ramp jump bigger than this share of the working weight. */
export const MAX_JUMP_PCT = 0.15;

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
	const barbell = input.loadType === "barbell";
	// §1.5 rule 3: the 90 % step only if working reps ≤ 3 or W ≥ ~85 % of e1RM; otherwise the
	// ramp tops out at 85 %.
	const max = input.e1rmKg ?? e1rm(W, input.workingReps) ?? W;
	const topPct = input.workingReps <= 3 || W >= 0.85 * max ? 0.9 : 0.85;
	// Barbell ramps start from the empty bar; others from ~40 % (STEPS[0]).
	const start = barbell ? B : Math.max(B, STEPS[0][0] * W);
	const top = topPct * W;
	if (barbell && B < W)
		plan.sets.push({
			weightKg: B,
			reps: input.firstOfSession ? 8 : 5,
			pct: null,
		});
	if (top > start) {
		// §1.5 rule 2 sets the jump size (20 kg lower-body barbell, 15 kg upper-body barbell,
		// 25 % of W otherwise), capped at 5 sets. Design choice: also cap each jump at 15 % of W,
		// and space the steps evenly from the start to the top step instead of picking from the
		// fixed list, which leaves big gaps when fewer than 5 steps are taken.
		const kgStep = barbell ? (input.lowerBody ? 20 : 15) : 0.25 * W;
		const jump = Math.min(kgStep, MAX_JUMP_PCT * W);
		const n = Math.min(5, Math.max(1, Math.ceil((top - start) / jump)));
		// Non-barbell ramps include their 40 % start as the first set.
		for (let i = barbell ? 1 : 0; i <= n; i++) {
			const target = start + ((top - start) * i) / n;
			const pct = Math.round((target / W) * 100) / 100;
			const load = round(target);
			// The bar itself is already the first set of a barbell ramp.
			if (load < W && (!barbell || load > B))
				plan.sets.push({ weightKg: load, reps: repsAt(pct), pct });
		}
	}
	// Dedupe consecutive equal loads (rounding can merge steps); keep the later, lower-rep one.
	plan.sets = plan.sets.filter(
		(s, i, all) => i === all.length - 1 || all[i + 1].weightKg !== s.weightKg,
	);
	return plan;
}
