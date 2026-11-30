// The next mesocycle after the comeback (or after any finished block): 3–5 accumulation weeks and
// one planned deload, 4–6 weeks in total (02 §2.4: planned deloads every 4–6 weeks are common
// practice [W]; the deload itself, halving sets at the same frequency, is the [M]-supported
// format, Bell et al. 2022 / Pritchard et al. 2015).
//
// Volume: each group's weekly direct-set target moves ±2 from the last block (volume.ts
// adjustTarget, §8.2). Within the block the first half runs 2 sets under target and the second
// half at target (RP-style ramp, design choice [W]). Effort: compounds start at RIR 3 then
// RIR 2, isolation RIR 2 then 1; spinal-loading lifts never below RIR 2 (02 §1.5).
import {
	BUILD_TARGETS,
	buildWeek,
	DELOAD,
	type Group,
	type PlannedWeek,
	type WeekSpec,
} from "./comeback.ts";
import type { GymSettings } from "./settings.ts";
import {
	adjustTarget,
	boundsOf,
	type GroupSignals,
	type VolumeChange,
} from "./volume.ts";

export const MIN_BLOCK_WEEKS = 4;
export const MAX_BLOCK_WEEKS = 6;
export const DEFAULT_BLOCK_WEEKS = 5;

export type Targets = Record<Group, number>;

/** Where a programme starts its first post-comeback block: the last build week's targets. */
export function comebackEndTargets(): Targets {
	const out = {} as Targets;
	for (const g of Object.keys(BUILD_TARGETS) as Group[])
		out[g] = BUILD_TARGETS[g][BUILD_TARGETS[g].length - 1];
	return out;
}

/** New per-group targets for the next block from last block's targets and its signals. */
export function nextTargets(
	current: Targets,
	signals: Partial<Record<Group, GroupSignals>>,
): { targets: Targets; changes: VolumeChange[] } {
	const targets = { ...current };
	const changes: VolumeChange[] = [];
	for (const g of Object.keys(current) as Group[]) {
		const s = signals[g];
		const c = s
			? adjustTarget(g, current[g], s)
			: {
					group: g,
					from: current[g],
					to: current[g],
					because: "hold" as const,
				};
		targets[g] = c.to;
		changes.push(c);
	}
	return { targets, changes };
}

/** Week specs of one block, numbered from `firstWeek`. */
export function blockSpecs(input: {
	firstWeek: number;
	mesocycle: number;
	weeks: number;
	targets: Targets;
}): WeekSpec[] {
	const total = Math.min(
		MAX_BLOCK_WEEKS,
		Math.max(MIN_BLOCK_WEEKS, Math.round(input.weeks)),
	);
	const accumulate = total - 1;
	const half = Math.ceil(accumulate / 2);
	const out: WeekSpec[] = [];
	for (let i = 0; i < accumulate; i++) {
		const targets = {} as Targets;
		for (const g of Object.keys(input.targets) as Group[]) {
			const t = input.targets[g];
			// First half 2 under target, never below the group's floor (or 0 for untargeted).
			targets[g] = t <= 0 ? 0 : i < half ? Math.max(boundsOf(g)[0], t - 2) : t;
		}
		out.push({
			week: input.firstWeek + i,
			phase: "build",
			mesocycle: input.mesocycle,
			targets,
			rirCompound: i === 0 ? 3 : 2,
			rirIsolation: i < half ? 2 : 1,
			loadMultiplier: 1,
		});
	}
	const deload = {} as Targets;
	for (const g of Object.keys(input.targets) as Group[])
		deload[g] = Math.round(input.targets[g] * DELOAD.setsMultiplier);
	out.push({
		week: input.firstWeek + accumulate,
		phase: "deload",
		mesocycle: input.mesocycle,
		targets: deload,
		rirCompound: DELOAD.rir,
		rirIsolation: DELOAD.rir,
		loadMultiplier: DELOAD.loadMultiplier,
	});
	return out;
}

/** The block's planned weeks (loads come from logged history at session start). */
export function generateBlock(input: {
	days: 3 | 4 | 5 | 6;
	firstWeek: number;
	mesocycle: number;
	weeks: number;
	targets: Targets;
	settings: GymSettings;
}): { specs: WeekSpec[]; weeks: PlannedWeek[] } {
	const specs = blockSpecs(input);
	return {
		specs,
		weeks: specs.map((s) => buildWeek(input.days, s, {}, input.settings)),
	};
}
