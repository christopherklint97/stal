// Health & energy drafts on the server: the context the validator needs (this week's queue, her
// rungs and ladders) and applying a draft through the same paths her own taps use.

import { z } from "zod";
import {
	type HealthCtx,
	type HealthDraftPayload,
	isHealthSlot,
	validateHealthDraft,
} from "#/engine/health/drafts.ts";
import {
	hasHarder,
	ladderFor,
	nextStep,
	type Pattern,
} from "#/engine/health/ladders.ts";
import {
	conservativeMode,
	type EquipLevel,
	type MinuteBucket,
	runPathAllowed,
	type Weekday,
} from "#/engine/health/profile.ts";
import { swapTop } from "#/engine/health/progression.ts";
import { planned } from "#/engine/health/session.ts";
import { tr } from "#/engine/text.ts";
import type { HarderDto } from "#/lib/api-types.ts";
import { exerciseInfos } from "./engine.ts";
import {
	addHarderRequest,
	conservativePatterns,
	goalOf,
	healthToday,
	ladderFilter,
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
	const filter = ladderFilter({ p, mode: h.mode, now });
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
	const kept = conservativePatterns({ p, mode: h.mode, now });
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
			const s = statesAt(level).get(pattern);
			return s
				? swapTop(level, ladderFor(pattern, level, filter), s.rank)
				: null;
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
		conservative: (slot) => kept.has(parseSlot(slot).pattern),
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

export const harderInput = z.object({
	slot: z.string().max(24),
	/** false: what the harder version would be; true: switch to it. */
	apply: z.boolean().optional(),
	/** Asked during a workout: its start, so what she logs there counts on the new rung. */
	at: z.number().int().optional(),
});

/**
 * "Harder version" (her own request): one rung up from what she does in the slot now. From an
 * easier swap that is a step back towards the plan; from the plan's rung it moves the slot up,
 * unless the slot is kept conservative. Refusals come back as plain text, not errors.
 */
export function harderVersion(
	input: z.infer<typeof harderInput>,
	now = Date.now(),
): HarderDto {
	const ctx = healthCtx(now);
	if (!ctx) throw new HttpError(409, "no health profile");
	const slot = input.slot;
	const ladder = isHealthSlot(slot) ? ctx.ladder(slot) : [];
	const rank = isHealthSlot(slot) ? ctx.rank(slot) : null;
	const current = isHealthSlot(slot) ? ctx.current(slot) : null;
	// Where she is: the plan's rung when she does its exercise (tempo rungs repeat an exercise),
	// else the rung of the swap she chose.
	const from =
		rank != null && ladder[rank]?.ex === current
			? rank
			: ladder.findIndex((r) => r.ex === current);
	const up = nextStep(ladder, from);
	const next = from >= 0 ? ladder[up] : undefined;
	if (rank != null && from >= 0 && !next)
		return {
			ok: false,
			message: tr(
				slot.endsWith("@gym") && hasHarder(slot, current ?? "")
					? {
							en: "While something hurts, or the plan is kept light, this lift stays with the lighter version.",
							sv: "Så länge något gör ont, eller planen hålls lätt, är det den lättare varianten som gäller här.",
						}
					: slot.endsWith("@gym")
						? {
								en: "There's no harder version here. At the gym more weight is the next step, and it comes when you reach the top of the reps.",
								sv: "Det finns ingen svårare variant här. På gymmet är nästa steg mer vikt, och det kommer när du når det högsta antalet repetitioner.",
							}
						: {
								en: "This is already the hardest version for your equipment. More reps, slower lowering or an extra set come next.",
								sv: "Det här är redan den svåraste varianten för din utrustning. Fler repetitioner, långsammare sänkning eller ett extra set kommer härnäst.",
							},
			),
		};
	const payload = {
		kind: "health_swap" as const,
		slot,
		toExerciseId: next?.ex ?? "",
	};
	const v = validateHealthDraft(payload, { ...ctx, harderOk: true });
	if (!v.ok || !next || !current || rank == null)
		return {
			ok: false,
			message: v.violations[0]?.message ?? "",
		};
	const out = {
		ok: true as const,
		from: current,
		fromTempo: ladder[from]?.tempo ?? null,
		to: next.ex,
		toTempo: next.tempo ?? null,
	};
	if (!input.apply) return { ...out, planned: null };
	if (up > rank) {
		// Above the plan's rung: the slot moves up from the start given (a workout in progress:
		// its start, within the last day), else now.
		const start =
			input.at != null && input.at <= now && now - input.at < 86_400_000
				? input.at
				: now;
		addHarderRequest(slot, next.ex, start);
	} else applyHealthDraft(payload, now);
	const h = healthToday(now);
	const { pattern, level } = parseSlot(slot);
	const s = h
		? patternStates(
				{ p: h.profile, mode: h.mode, hold: false, now },
				level,
				undefined,
				overrides(),
			).get(pattern)
		: undefined;
	return {
		...out,
		planned: s && h ? planned(s, s.sets, 20, conservativeMode(h.mode)) : null,
	};
}
