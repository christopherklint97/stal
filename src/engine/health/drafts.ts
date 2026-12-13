// Health & energy drafts (research 05 §6.5, `allowed_adjustments`): what the coach may propose
// for this profile, checked by the engine before she can apply it. The coach may swap within a
// pattern at the same or an easier rung, move a session within the week, use the 10-minute
// version, change an aerobic session's kind of movement (same minutes), and update her
// equipment, days or minutes. It may not advance a rung, raise targets, start the walk–run path
// or work around a paused plan. Her own "Harder version" request goes through the same check
// with `harderOk`: one rung up, never on a slot kept conservative. Pure: the server builds the context, this module answers, with
// the same Validation shape as the other drafts.
import { tr } from "../text.ts";
import type { Rung } from "./ladders.ts";
import { PATTERNS } from "./ladders.ts";
import {
	conservativeMode,
	EQUIPMENT,
	type EquipmentItem,
	type HealthMode,
	type HealthProfile,
	isPregnant,
	MINUTE_BUCKETS,
	type MinuteBucket,
	type Modality,
} from "./profile.ts";
import {
	ACTIVITY_KINDS,
	type ActivityKind,
	DEFAULT_INTENSITY,
	type QueueItem,
} from "./week.ts";

export type HealthDraftPayload =
	| { kind: "health_swap"; slot: string; toExerciseId: string }
	| { kind: "health_move"; itemId: string; toDay: number }
	| { kind: "health_short"; itemId: string }
	| { kind: "health_modality"; itemId: string; modality: ActivityKind }
	| { kind: "health_equipment"; equipment: HealthProfile["equipment"] }
	| {
			kind: "health_schedule";
			days?: number[];
			minutes?: MinuteBucket;
			gymDays?: number[];
	  };

export type HealthDraftKind = HealthDraftPayload["kind"];

export const isHealthDraft = (p: { kind: string }): p is HealthDraftPayload =>
	(HEALTH_DRAFT_KINDS as readonly string[]).includes(p.kind);
export const HEALTH_DRAFT_KINDS: readonly HealthDraftKind[] = [
	"health_swap",
	"health_move",
	"health_short",
	"health_modality",
	"health_equipment",
	"health_schedule",
];

export type HealthCtx = {
	profile: HealthProfile;
	mode: HealthMode;
	/** Today, Monday = 0. */
	weekday: number;
	queue: readonly (QueueItem & { done: boolean })[];
	/** The rungs a slot (`pattern@level`) offers her, easiest first. */
	ladder: (slot: string) => readonly Rung[];
	/** Her current rung in a slot; null when the pattern is paused (a red flag). */
	rank: (slot: string) => number | null;
	/** The exercise she does in a slot now (her own swap, or the rung). */
	current: (slot: string) => string | null;
	name: (exerciseId: string) => string;
	/** The walk–run path is allowed (not pregnant, no screen block) and she opted in. */
	runOk: boolean;
	/**
	 * The slot is kept on reps only (light, pregnancy or postpartum mode, or an amber pain flag on
	 * its region). Unknown means conservative.
	 */
	conservative?: (slot: string) => boolean;
	/**
	 * She asked for the harder version herself: one rung up is allowed where the slot isn't
	 * conservative. Coach drafts never set this; they stay at the same or an easier rung.
	 */
	harderOk?: boolean;
};

type V = { code: string; message: string };
export type HealthValidation = {
	ok: boolean;
	violations: V[];
	warnings: string[];
	changes: {
		exerciseId: null;
		field: string;
		before: string | number | null;
		after: string | number | null;
		sessions: number;
	}[];
};

const DAY_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_SV = ["mån", "tis", "ons", "tors", "fre", "lör", "sön"];
export const dayName = (d: number) =>
	tr({ en: DAY_EN[d] ?? String(d), sv: DAY_SV[d] ?? String(d) });
const dayList = (ds: readonly number[]) =>
	[...ds]
		.sort((a, b) => a - b)
		.map(dayName)
		.join(", ");

const ACTIVITY: Record<ActivityKind, [en: string, sv: string]> = {
	brisk_walk: ["brisk walk", "rask promenad"],
	easy_run: ["easy run", "lugn löptur"],
	walk_run: ["walk–run", "gå–spring"],
	cycling: ["cycling", "cykling"],
	swimming: ["swimming", "simning"],
	dancing: ["dancing", "dans"],
	hiking: ["hiking", "vandring"],
	stairs: ["stairs", "trappor"],
	other: ["other movement", "annan rörelse"],
};
export const activityName = (k: ActivityKind) =>
	tr({ en: ACTIVITY[k][0], sv: ACTIVITY[k][1] });

const ITEM: Record<EquipmentItem, [en: string, sv: string]> = {
	bands: ["bands", "gummiband"],
	dumbbells: ["dumbbells", "hantlar"],
	kettlebell: ["kettlebell", "kettlebell"],
	pullup_bar: ["pull-up bar", "chinsräcke"],
	step: ["step", "steppbräda"],
	chair: ["chair", "stol"],
	mat: ["mat", "matta"],
};
function equipmentText(e: HealthProfile["equipment"]): string {
	const parts = e.items.map((i) => tr({ en: ITEM[i][0], sv: ITEM[i][1] }));
	if (e.dumbbellsKg.length)
		parts.push(
			tr({
				en: `dumbbells ${e.dumbbellsKg.join("/")} kg`,
				sv: `hantlar ${e.dumbbellsKg.join("/")} kg`,
			}).replaceAll(".", tr({ en: ".", sv: "," })),
		);
	if (e.gym !== "never")
		parts.push(
			tr({
				en: e.gym === "regularly" ? "gym regularly" : "gym sometimes",
				sv: e.gym === "regularly" ? "gym ofta" : "gym ibland",
			}),
		);
	return parts.length ? parts.join(", ") : tr({ en: "none", sv: "inget" });
}

/** Activity kinds that come from a modality she dislikes (§2.3). */
const DISLIKE: Partial<Record<ActivityKind, Modality>> = {
	brisk_walk: "walking",
	easy_run: "running",
	walk_run: "running",
	cycling: "cycling",
	swimming: "swimming",
	dancing: "dancing",
	hiking: "hiking",
};

const SLOT = new RegExp(`^(${PATTERNS.join("|")})@(none|bands|db|gym)$`);
/** A strength slot id, `pattern@level`. */
export const isHealthSlot = (slot: string) => SLOT.test(slot);

export function validateHealthDraft(
	payload: HealthDraftPayload,
	ctx: HealthCtx | null,
): HealthValidation {
	const violations: V[] = [];
	const warnings: string[] = [];
	const changes: HealthValidation["changes"] = [];
	const done = (): HealthValidation => ({
		ok: violations.length === 0,
		violations,
		warnings,
		changes,
	});
	if (!ctx) {
		violations.push({
			code: "no_health_profile",
			message: tr({
				en: "These changes are for the Health & energy goal.",
				sv: "De här ändringarna gäller målet Hälsa och energi.",
			}),
		});
		return done();
	}
	const profileChange =
		payload.kind === "health_equipment" || payload.kind === "health_schedule";
	if (ctx.mode === "blocked" && !profileChange) {
		violations.push({
			code: "plan_paused",
			message: tr({
				en: "The plan is paused until a doctor has said it's fine to start; nothing can be planned before that.",
				sv: "Planen är pausad tills en läkare har sagt att det går bra att börja; inget kan planeras innan dess.",
			}),
		});
		return done();
	}
	const open = (id: string) => {
		const item = ctx.queue.find((q) => q.id === id);
		if (!item) {
			violations.push({
				code: "unknown_item",
				message: tr({
					en: `There is no session "${id}" this week.`,
					sv: `Det finns inget pass "${id}" den här veckan.`,
				}),
			});
			return null;
		}
		if (item.done || item.status !== "planned" || item.dropped) {
			violations.push({
				code: "item_closed",
				message: tr({
					en: "That session is already done or off this week's list.",
					sv: "Det passet är redan gjort eller borttaget från veckans lista.",
				}),
			});
			return null;
		}
		return item;
	};
	const openStrength = ctx.queue.filter(
		(q) =>
			q.kind === "strength" && !q.done && q.status === "planned" && !q.dropped,
	);

	if (payload.kind === "health_swap") {
		if (!SLOT.test(payload.slot)) {
			violations.push({
				code: "unknown_slot",
				message: tr({
					en: `Unknown movement "${payload.slot}".`,
					sv: `Okänd rörelse "${payload.slot}".`,
				}),
			});
			return done();
		}
		const rank = ctx.rank(payload.slot);
		if (rank == null) {
			violations.push({
				code: "pattern_paused",
				message: tr({
					en: "That movement is paused while the pain flag for it is active.",
					sv: "Den rörelsen är pausad så länge smärtflaggan för den gäller.",
				}),
			});
			return done();
		}
		const ladder = ctx.ladder(payload.slot);
		// Her harder version may be the next rung's slow or paused take on the same exercise.
		const to =
			ctx.harderOk && ladder[rank + 1]?.ex === payload.toExerciseId
				? rank + 1
				: ladder.findIndex((r) => r.ex === payload.toExerciseId);
		if (to < 0) {
			violations.push({
				code: "not_on_ladder",
				message: tr({
					en: `${ctx.name(payload.toExerciseId)} isn't one of the versions of this movement your equipment allows.`,
					sv: `${ctx.name(payload.toExerciseId)} är inte en av varianterna av den här rörelsen som din utrustning räcker till.`,
				}),
			});
			return done();
		}
		const oneUp =
			to === rank + 1 &&
			ctx.harderOk === true &&
			ctx.conservative?.(payload.slot) === false;
		if (to > rank && !oneUp) {
			violations.push({
				code: "harder_rung",
				message:
					ctx.harderOk && to > rank + 1
						? tr({
								en: "A harder version goes one step at a time.",
								sv: "En svårare variant tas ett steg i taget.",
							})
						: tr({
								en: "A swap can only go to the same or an easier version. The next step comes from the plan, when the current one feels good.",
								sv: "Ett byte kan bara gå till samma eller en lättare variant. Nästa steg kommer från planen när den nuvarande känns bra.",
							}),
			});
			return done();
		}
		const now = ctx.current(payload.slot);
		if (now === payload.toExerciseId)
			warnings.push(
				tr({
					en: "That's already the exercise in this slot.",
					sv: "Det är redan övningen på den platsen.",
				}),
			);
		changes.push({
			exerciseId: null,
			field: "exercise",
			before: now ? ctx.name(now) : null,
			after: ctx.name(payload.toExerciseId),
			sessions: openStrength.length,
		});
		return done();
	}

	if (payload.kind === "health_move") {
		const item = open(payload.itemId);
		if (!item) return done();
		const to = payload.toDay;
		if (!Number.isInteger(to) || to < ctx.weekday || to > 6) {
			violations.push({
				code: "day_out_of_week",
				message: tr({
					en: "A session can move to today or a later day this week.",
					sv: "Ett pass kan flyttas till i dag eller en senare dag den här veckan.",
				}),
			});
			return done();
		}
		if (item.kind === "strength") {
			const others = openStrength.filter((q) => q.id !== item.id);
			if (others.some((q) => q.day === to)) {
				violations.push({
					code: "two_strength_one_day",
					message: tr({
						en: "There's already a strength session that day; two in one day is too much.",
						sv: "Det finns redan ett styrkepass den dagen; två samma dag blir för mycket.",
					}),
				});
				return done();
			}
			if (others.some((q) => Math.abs(q.day - to) === 1))
				warnings.push(
					tr({
						en: "Strength sessions work best with a day in between.",
						sv: "Styrkepass fungerar bäst med en dag emellan.",
					}),
				);
		}
		if (!ctx.profile.days.includes(to as never))
			warnings.push(
				tr({
					en: `${dayName(to)} isn't one of your usual training days.`,
					sv: `${dayName(to)} är inte en av dina vanliga träningsdagar.`,
				}),
			);
		changes.push({
			exerciseId: null,
			field: "day",
			before: dayName(item.day),
			after: dayName(to),
			sessions: 1,
		});
		return done();
	}

	if (payload.kind === "health_short") {
		const item = open(payload.itemId);
		if (!item) return done();
		if (item.kind !== "strength") {
			violations.push({
				code: "not_strength",
				message: tr({
					en: "Only strength sessions have a 10-minute version.",
					sv: "Bara styrkepass har en 10-minutersversion.",
				}),
			});
			return done();
		}
		if (item.version === "short")
			warnings.push(
				tr({
					en: "It's already the 10-minute version.",
					sv: "Det är redan 10-minutersversionen.",
				}),
			);
		changes.push({
			exerciseId: null,
			field: "minutes",
			before: item.minutes,
			after: 10,
			sessions: 1,
		});
		return done();
	}

	if (payload.kind === "health_modality") {
		const item = open(payload.itemId);
		if (!item) return done();
		if (item.kind !== "aerobic") {
			violations.push({
				code: "not_aerobic",
				message: tr({
					en: "Only walks and other cardio sessions have a kind of movement to change.",
					sv: "Bara promenader och andra konditionspass har en rörelseform att byta.",
				}),
			});
			return done();
		}
		if (!(ACTIVITY_KINDS as readonly string[]).includes(payload.modality)) {
			violations.push({
				code: "unknown_activity",
				message: tr({
					en: "Unknown kind of movement.",
					sv: "Okänd rörelseform.",
				}),
			});
			return done();
		}
		const running =
			payload.modality === "easy_run" || payload.modality === "walk_run";
		if (running && !ctx.runOk) {
			violations.push({
				code: "run_not_started",
				message: tr({
					en: "Running is only planned once you've chosen the walk–run path yourself in settings, and only when it suits you right now.",
					sv: "Löpning planeras bara när du själv har valt gå–spring-vägen i inställningarna, och bara när det passar just nu.",
				}),
			});
			return done();
		}
		// Light, pregnancy and early postpartum keep cardio at a talking pace: nothing vigorous.
		if (
			DEFAULT_INTENSITY[payload.modality] === "vigorous" &&
			(conservativeMode(ctx.mode) || isPregnant(ctx.profile))
		) {
			violations.push({
				code: "mode_limit",
				message: tr({
					en: "For now the plan keeps cardio at a talking pace, so stair and other hard sessions aren't planned.",
					sv: "Just nu håller planen konditionen i pratfart, så trappass och andra tunga pass planeras inte.",
				}),
			});
			return done();
		}
		const disliked = DISLIKE[payload.modality];
		if (disliked && ctx.profile.prefs.dislikes.includes(disliked))
			warnings.push(
				tr({
					en: "You said you don't enjoy this one.",
					sv: "Du har sagt att du inte gillar den här.",
				}),
			);
		changes.push({
			exerciseId: null,
			field: "activity",
			before: item.modality ? activityName(item.modality) : null,
			after: activityName(payload.modality),
			sessions: 1,
		});
		return done();
	}

	if (payload.kind === "health_equipment") {
		const e = payload.equipment;
		const before = equipmentText(ctx.profile.equipment);
		const after = equipmentText(e);
		if (e.items.some((i) => !(EQUIPMENT as readonly string[]).includes(i)))
			violations.push({
				code: "unknown_equipment",
				message: tr({ en: "Unknown equipment.", sv: "Okänd utrustning." }),
			});
		if (before === after)
			warnings.push(tr({ en: "Nothing changes.", sv: "Inget ändras." }));
		changes.push({
			exerciseId: null,
			field: "equipment",
			before,
			after,
			sessions: openStrength.length,
		});
		return done();
	}

	// health_schedule
	const days = payload.days ?? ctx.profile.days;
	const gymDays = payload.gymDays ?? ctx.profile.gymDays;
	const minutes = payload.minutes ?? ctx.profile.minutes;
	if (
		days.length === 0 ||
		days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
	)
		violations.push({
			code: "bad_days",
			message: tr({
				en: "Pick at least one day, Monday to Sunday.",
				sv: "Välj minst en dag, måndag till söndag.",
			}),
		});
	if (gymDays.some((d) => !days.includes(d as never)))
		violations.push({
			code: "gym_day_not_training_day",
			message: tr({
				en: "Gym days have to be training days too.",
				sv: "Gymdagar måste också vara träningsdagar.",
			}),
		});
	if (!(MINUTE_BUCKETS as readonly number[]).includes(minutes))
		violations.push({
			code: "bad_minutes",
			message: tr({
				en: "Minutes per session are 20, 30, 45 or 60.",
				sv: "Minuter per pass är 20, 30, 45 eller 60.",
			}),
		});
	if (payload.days)
		changes.push({
			exerciseId: null,
			field: "trainingDays",
			before: dayList(ctx.profile.days),
			after: dayList(days),
			sessions: ctx.queue.filter((q) => !q.done).length,
		});
	if (payload.minutes)
		changes.push({
			exerciseId: null,
			field: "minutes",
			before: ctx.profile.minutes,
			after: minutes,
			sessions: ctx.queue.filter((q) => !q.done).length,
		});
	if (payload.gymDays)
		changes.push({
			exerciseId: null,
			field: "gymDays",
			before: dayList(ctx.profile.gymDays) || "–",
			after: dayList(gymDays) || "–",
			sessions: openStrength.length,
		});
	if (changes.length === 0)
		violations.push({
			code: "nothing_to_change",
			message: tr({ en: "Nothing to change.", sv: "Inget att ändra." }),
		});
	else
		warnings.push(
			tr({
				en: "This week's plan is rebuilt from the new answers; what's already done stays done.",
				sv: "Veckans plan byggs om utifrån de nya svaren; det som redan är gjort räknas fortfarande.",
			}),
		);
	return done();
}
