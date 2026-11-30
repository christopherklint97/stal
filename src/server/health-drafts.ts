// Health & energy drafts on the server: the context the validator needs (this week's queue, her
// rungs and ladders) and applying a draft through the same paths her own taps use.

import type { HealthCtx, HealthDraftPayload } from "#/engine/health/drafts.ts";
import { filterOf, ladderFor, type Pattern } from "#/engine/health/ladders.ts";
import {
	type EquipLevel,
	type MinuteBucket,
	runPathAllowed,
	type Weekday,
} from "#/engine/health/profile.ts";
import { exerciseInfos } from "./engine.ts";
import {
	goalOf,
	healthToday,
	overrides,
	patternStates,
	saveGoal,
	setOverride,
	updateItem,
} from "./health.ts";
import { HttpError } from "./http.ts";

const parseSlot = (slot: string) => {
	const [pattern, level] = slot.split("@") as [Pattern, EquipLevel];
	return { pattern, level };
};

/** The validator's view of her week; null unless the goal is Health & energy. */
export function healthCtx(now = Date.now()): HealthCtx | null {
	const h = healthToday(now);
	if (!h) return null;
	const p = h.profile;
	const filter = filterOf(p);
	const ovr = overrides();
	// The plan's rungs (what a swap is checked against) and the sessions' (swaps applied).
	const states = new Map<string, ReturnType<typeof patternStates>>();
	const statesAt = (level: EquipLevel, swapped = false) => {
		const key = `${level}:${swapped}`;
		let s = states.get(key);
		if (!s) {
			s = patternStates(
				{ p, mode: h.mode, hold: false, now },
				level,
				undefined,
				swapped ? ovr : undefined,
			);
			states.set(key, s);
		}
		return s;
	};
	let infos: ReturnType<typeof exerciseInfos> | null = null;
	return {
		profile: p,
		mode: h.mode,
		weekday: h.weekday,
		queue: h.queue,
		ladder: (slot) => {
			const { pattern, level } = parseSlot(slot);
			return ladderFor(pattern, level, filter);
		},
		rank: (slot) => {
			const { pattern, level } = parseSlot(slot);
			return statesAt(level).get(pattern)?.rank ?? null;
		},
		current: (slot) => {
			const { pattern, level } = parseSlot(slot);
			return statesAt(level, true).get(pattern)?.rung.ex ?? null;
		},
		name: (id) => {
			infos ??= exerciseInfos();
			return infos.get(id)?.name ?? id;
		},
		runOk: p.runPath && runPathAllowed(p, now),
	};
}

/** Apply a validated health draft (drafts.ts applyDraft runs it inside its transaction). */
export function applyHealthDraft(d: HealthDraftPayload, now = Date.now()) {
	const { health: p } = goalOf();
	if (!p) throw new HttpError(409, "no health profile");
	switch (d.kind) {
		case "health_swap": {
			const { pattern, level } = parseSlot(d.slot);
			const s = patternStates(
				{ p, mode: healthToday(now)?.mode ?? "normal", hold: false, now },
				level,
			).get(pattern);
			// Back to the plan's own rung: drop the swap instead of pinning it.
			setOverride(
				d.slot,
				s?.rung.ex === d.toExerciseId ? null : d.toExerciseId,
			);
			return;
		}
		case "health_move":
			updateItem(d.itemId, { day: d.toDay }, now);
			return;
		case "health_short":
			updateItem(d.itemId, { version: "short" }, now);
			return;
		case "health_modality":
			updateItem(d.itemId, { modality: d.modality }, now);
			return;
		case "health_equipment":
		case "health_schedule": {
			const { at: _at, ...screen } = p.screen;
			const { onboardedAt: _o, ...rest } = p;
			saveGoal(
				{
					goal: "health",
					health: {
						...rest,
						screen,
						...(d.kind === "health_equipment"
							? { equipment: d.equipment }
							: {
									days: (d.days ?? p.days) as Weekday[],
									gymDays: (d.gymDays ?? p.gymDays) as Weekday[],
									minutes: (d.minutes ?? p.minutes) as MinuteBucket,
								}),
					},
				},
				now,
			);
			return;
		}
	}
}
