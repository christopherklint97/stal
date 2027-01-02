// Coach tools for the Health & energy goal (research 05 §6.5): the week, check-in summaries and
// their movement patterns, in plain words rather than training numbers, plus the drafts this
// profile allows. The strength-only tools (e1RM trends, volume, the programme) aren't offered.
import {
	LADDERS,
	nextStep,
	PATTERNS,
	type Pattern,
} from "#/engine/health/ladders.ts";
import {
	type EquipLevel,
	levelForDay,
	type Weekday,
} from "#/engine/health/profile.ts";
import { swapTop } from "#/engine/health/progression.ts";
import { ACTIVITY_KINDS } from "#/engine/health/week.ts";
import type { HealthDto } from "#/lib/api-types.ts";
import { legsFirst, overrides, patternStates } from "../health.ts";
import { healthCtx } from "../health-drafts.ts";
import {
	type CoachData,
	fn,
	propose,
	rationale,
	TOOLS,
	type Tool,
	type ToolCtx,
} from "./tools.ts";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** Engine reason codes for the week, in plain words for the model to pass on. */
export const WEEK_WHY: Record<string, string> = {
	START_BASE: "first weeks: starting from what the user already does",
	RAMP: "a small step up from last week, because last week went well",
	HOLD: "holding at last week's amount (last week was partly done)",
	HOLD_ENERGY: "holding steady: energy has been lower than usual this week",
	MAINTENANCE:
		"a light week (two short strength sessions and easy walks) because energy has been low for two weeks",
	REENTRY: "easing back in after two or more weeks off",
	RIGHT_SIZE: "sized to fit their days and minutes",
	AEROBIC_VIA_EVERYDAY:
		"some movement minutes come from everyday walking rather than set sessions",
	MOBILITY_IN_COOLDOWN: "mobility is folded into the end of strength sessions",
	RUN_PATH_AFTER_WALKING:
		"the walk–run path the user chose starts once 30 minutes of brisk walking feels easy",
	SCREEN_BLOCKED:
		"the plan is paused until a doctor has said it's fine to start",
	NO_DAYS: "no training days chosen",
	MODE_LIGHT: "light mode: everything at an easy effort",
	MODE_PREGNANCY:
		"pregnancy mode: talking pace, easy-to-good effort, no lying on the back later on",
	MODE_POSTPARTUM:
		"postpartum mode: a gentle rebuild from the easiest versions",
	DROP_MOBILITY: "a mobility session was left out because the week got short",
	SHORTEN_AEROBIC: "a walk was shortened to fit the days left",
	STRENGTH_TO_SHORT: "a strength session became the 10-minute version to fit",
	DROP_AEROBIC: "a cardio session was left out because the week got short",
	DROP_STRENGTH: "a strength session was left out because the week got short",
	REST_AFTER_LEGS:
		"no strength the day after a heavy leg day: a walk, mobility or rest instead",
};

/** Progression reason codes, in plain words. */
export const STEP_WHY: Record<string, string> = {
	CALIBRATE: "first sessions: finding the right level",
	CALIBRATE_DOWN: "an easier version, the first try was hard",
	CALIBRATE_UP: "a harder version, the first try was easy",
	ADD_REP: "one more rep than last time",
	ADD_TIME: "a few more seconds than last time",
	REPEAT: "same again",
	ADD_LOAD: "a slightly heavier weight",
	NEXT_BAND: "the next band up",
	NEXT_VARIATION: "a slightly harder version",
	REP_CAP_20: "a few more reps (up to 20)",
	SLOW_LOWERING: "the same exercise with a slower lowering",
	ADD_SET: "one more round",
	TOP_OF_LADDER: "the hardest version their equipment allows",
	RUNG_TOO_HARD: "an easier version, the last one was too hard",
	CONSERVATIVE: "careful: more reps only, no harder versions",
	REENTRY: "easier after a break",
	HOLD: "holding steady this week",
	SWAPPED: "the version they chose instead",
	FIND_WEIGHT:
		"first time on it at the gym: a cautious suggestion, they find the weight themselves",
	MORE_REPS: "the same weight for a rep or two more",
	LESS_LOAD: "a little lighter, the last time was too heavy",
	EMPTY_BAR: "first time on the barbell deadlift: the empty bar, 20 kg",
	BAR_TOO_HEAVY:
		"the bar was too heavy last time, so the deadlift is with dumbbells (weight per hand) until they have grown to the bar, or they choose the harder version",
	EASY_ELSEWHERE: "a little more: the movement felt easy in another workout",
	HARD_ELSEWHERE:
		"held back a little: the movement felt hard in another workout",
};

const MOVEMENT: Record<Pattern, string> = {
	squat: "squat (legs)",
	hinge: "hinge (hips and back of the legs)",
	push: "push (chest, shoulders, arms)",
	pull: "pull (upper back)",
	lunge: "lunge (one leg at a time)",
	core: "core",
	carry: "carry",
	glute: "glutes (bridge or hip thrust)",
	abduct: "side of the hips (small machine)",
	legcurl: "back of the thighs (small machine)",
};

function week(h: HealthDto, data: CoachData) {
	const t = h.targets;
	return {
		today: `${h.today} (${DAYS[h.weekday]})`,
		mode: h.mode,
		targets: {
			movementMinutes: t.aerobicMin,
			strengthSessions: t.strengthN,
			mobilitySessions: t.mobilityN,
			balanceSessions: t.balanceN,
		},
		done: {
			movementMinutes: h.progress.movementMin,
			strengthSessions: h.progress.strength,
			mobilitySessions: h.progress.mobility,
			daysWithMovement: h.progress.movedDays,
		},
		nextUp: h.nextUp,
		queue: h.queue.map((q) => ({
			id: q.id,
			kind: q.kind,
			what:
				q.kind === "strength"
					? q.gym
						? "gym full body"
						: `strength ${q.label ?? ""}`.trim()
					: q.kind === "mobility"
						? "mobility"
						: (q.modality ?? "brisk_walk"),
			minutes: q.version === "short" ? 10 : q.minutes,
			day: DAYS[q.day],
			date: q.date,
			status: q.done
				? "done"
				: q.dropped
					? "left out this week"
					: q.status === "skipped"
						? "skipped"
						: "to do",
			tenMinuteVersion: q.version === "short",
		})),
		why: [...new Set(h.reasons)].map((r) => WEEK_WHY[r] ?? r),
		loggedActivities: h.activities.map((a) => ({
			date: a.date,
			kind: a.kind,
			minutes: a.minutes,
			intensity: a.intensity,
		})),
		welcomeBack: h.welcomeBack,
		note: "Movement minutes: moderate minutes count once, vigorous twice. The targets are this week's step toward the 150-minute guideline; never raise them.",
		names: Object.fromEntries(
			Object.values(h.sessions).flatMap((s) =>
				s.full.exercises.map((e) => [e.exerciseId, data.name(e.exerciseId)]),
			),
		),
	};
}

const avg = (xs: number[]) =>
	xs.length
		? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10
		: null;

function checkinSummary(h: HealthDto, days: number) {
	const all = [...h.checkins, ...(h.checkin ? [h.checkin] : [])];
	const since = (n: number) => {
		const from = new Date(Date.parse(`${h.today}T00:00:00Z`) - (n - 1) * 864e5)
			.toISOString()
			.slice(0, 10);
		return all.filter((c) => c.date >= from);
	};
	const last = since(days);
	const two = since(14);
	return {
		scale:
			"energy, mood and sleep 1–5 (5 best); a check-in can only make a day gentler",
		today: h.checkin,
		todayOptions: h.adjust
			? { level: h.adjust.level, options: h.adjust.options }
			: null,
		checkinsInPeriod: last.length,
		averages: {
			energy: avg(last.map((c) => c.energy)),
			mood: avg(last.map((c) => c.mood)),
			sleep: avg(last.map((c) => c.sleep)),
			energy28Days: avg(since(28).map((c) => c.energy)),
		},
		lowEnergyDaysLast14: two.filter((c) => c.energy <= 2).length,
		lowMoodDaysLast14: two.filter((c) => c.mood <= 2).length,
		illDaysLast14: two.filter((c) => c.ill !== "none").length,
		flags: h.flags,
		pattern: h.pattern
			? {
					energyAfterDaysWithMovement: h.pattern.afterActive,
					energyOtherDays: h.pattern.other,
					caveat:
						"Their own numbers: this shows a pattern, not proof of cause. Never say movement causes the difference.",
				}
			: null,
	};
}

function patterns(h: HealthDto, data: CoachData) {
	const p = h.profile;
	const levels = new Set<EquipLevel>(
		h.queue
			.filter((q) => q.kind === "strength" && !q.done)
			.map((q) => levelForDay(p, q.day)),
	);
	if (levels.size === 0) levels.add(levelForDay(p, h.weekday as Weekday));
	const ctx = healthCtx(data.now);
	const ovr = overrides();
	const out = [];
	for (const level of levels) {
		const c = { p, mode: h.mode, hold: false, now: data.now };
		const states = patternStates(c, level);
		const swapped = patternStates(c, level, undefined, ovr);
		for (const pattern of PATTERNS) {
			const slot = `${pattern}@${level}`;
			const s = states.get(pattern);
			// Only sessions led by legs and glutes have the glute slot and its small extras.
			if (["glute", "abduct", "legcurl"].includes(pattern) && !legsFirst(c))
				continue;
			if (level !== "gym" && !LADDERS[pattern].none) continue;
			// Every gym day has the leg press; step-ups are a swap in that slot.
			if (level === "gym" && pattern === "lunge") continue;
			if (!s) {
				out.push({ slot, movement: MOVEMENT[pattern], paused: true });
				continue;
			}
			const ladder = ctx?.ladder(slot) ?? [];
			const harder = ladder[nextStep(ladder, s.rank)];
			// What her sessions use now (her swap, if it still applies); options follow the plan.
			const e = swapped.get(pattern) ?? s;
			out.push({
				slot,
				movement: MOVEMENT[pattern],
				equipment: level,
				now: { exerciseId: e.rung.ex, name: data.name(e.rung.ex) },
				prescription:
					e.rung.iso || e.rung.carry
						? `${e.sets} × ${e.target} seconds`
						: `${e.sets} × ${e.repMin}–${e.repMax}${e.rung.uni ? " each side" : ""}`,
				band: e.band,
				kg: e.loadKg,
				nextTime: STEP_WHY[e.reason] ?? e.reason,
				sameOrEasierOptions: ladder
					.slice(0, swapTop(level, ladder, s.rank) + 1)
					.map((r) => ({ exerciseId: r.ex, name: data.name(r.ex) })),
				nextHarderVersion: harder ? data.name(harder.ex) : null,
			});
		}
	}
	return {
		note: "Swaps may only go to the current or an easier option in the same slot. Harder versions come from the plan, never from a swap. At the gym progress is more weight on the same exercise; another exercise is only ever the user's own choice.",
		patterns: out,
	};
}

const dayEnum = { type: "string", enum: [...DAYS] };

export const HEALTH_TOOLS: Record<string, Tool> = {
	get_week: {
		spec: fn(
			"get_week",
			"This week: movement-minute, strength and mobility targets, what's done, the queue of sessions (id, kind, minutes, suggested day, status) with Next up, why the week looks like this, and logged walks and other activities.",
		),
		run: (_a, { data }: ToolCtx) =>
			data.health ? week(data.health, data) : { error: "no health profile" },
	},
	get_checkins: {
		spec: fn(
			"get_checkins",
			"Summary of their daily energy, mood and sleep check-ins: averages, low days in the last two weeks, today's check-in and the gentler options it offers, wellness flags, and their own energy pattern if there's enough data.",
			{ days: { type: "integer", minimum: 3, maximum: 28 } },
		),
		run: (a, { data }: ToolCtx) =>
			data.health
				? checkinSummary(
						data.health,
						Math.min(28, Math.max(3, Math.round(Number(a.days ?? 7)))),
					)
				: { error: "no health profile" },
	},
	get_patterns: {
		spec: fn(
			"get_patterns",
			"Their strength movements (squat, hinge, push, pull, lunge, core, carry) per equipment level this week: the exercise now with its slot, sets and reps, what happens next time, and the same-or-easier options a swap may use.",
		),
		run: (_a, { data }: ToolCtx) =>
			data.health
				? patterns(data.health, data)
				: { error: "no health profile" },
	},
	propose_swap_exercise: {
		write: true,
		spec: fn(
			"propose_swap_exercise",
			"Draft swapping the exercise in one slot (from get_patterns) for the current or an easier option in the same slot. Never a harder one.",
			{
				slot: { type: "string", description: "e.g. push@db" },
				toExerciseId: { type: "string" },
				rationale,
			},
			["slot", "toExerciseId", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{ kind: "health_swap", slot: a.slot, toExerciseId: a.toExerciseId },
				a.rationale,
				ctx,
			),
	},
	propose_move_session: {
		write: true,
		spec: fn(
			"propose_move_session",
			"Draft moving one of this week's sessions (id from get_week) to today or a later day this week.",
			{ itemId: { type: "string" }, toDay: dayEnum, rationale },
			["itemId", "toDay", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{
					kind: "health_move",
					itemId: a.itemId,
					toDay: DAYS.indexOf(a.toDay as (typeof DAYS)[number]),
				},
				a.rationale,
				ctx,
			),
	},
	propose_short_version: {
		write: true,
		spec: fn(
			"propose_short_version",
			"Draft using the 10-minute version of one of this week's strength sessions (id from get_week).",
			{ itemId: { type: "string" }, rationale },
			["itemId", "rationale"],
		),
		run: (a, ctx) =>
			propose({ kind: "health_short", itemId: a.itemId }, a.rationale, ctx),
	},
	propose_swap_aerobic_modality: {
		write: true,
		spec: fn(
			"propose_swap_aerobic_modality",
			"Draft changing the kind of movement for one of this week's cardio sessions (id from get_week); same minutes. Running kinds only if the user has opted in to the walk–run path.",
			{
				itemId: { type: "string" },
				modality: { type: "string", enum: [...ACTIVITY_KINDS] },
				rationale,
			},
			["itemId", "modality", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{ kind: "health_modality", itemId: a.itemId, modality: a.modality },
				a.rationale,
				ctx,
			),
	},
	propose_equipment_update: {
		write: true,
		spec: fn(
			"propose_equipment_update",
			"Draft updating their home equipment (the whole list) when the user says they have something new or no longer have something. The plan for this week is rebuilt from it.",
			{
				items: {
					type: "array",
					items: {
						type: "string",
						enum: [
							"bands",
							"dumbbells",
							"kettlebell",
							"pullup_bar",
							"step",
							"chair",
							"mat",
						],
					},
				},
				bands: {
					type: "array",
					items: { type: "string" },
					description: "band names, lightest first",
				},
				dumbbellsKg: { type: "array", items: { type: "number" } },
				kettlebellsKg: { type: "array", items: { type: "number" } },
				gym: { type: "string", enum: ["never", "occasionally", "regularly"] },
				rationale,
			},
			["items", "bands", "dumbbellsKg", "kettlebellsKg", "gym", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{
					kind: "health_equipment",
					equipment: {
						items: a.items,
						bands: a.bands,
						dumbbellsKg: a.dumbbellsKg,
						kettlebellsKg: a.kettlebellsKg,
						gym: a.gym,
					},
				},
				a.rationale,
				ctx,
			),
	},
	propose_days_minutes: {
		write: true,
		spec: fn(
			"propose_days_minutes",
			"Draft changing their training days, minutes per session (20, 30, 45 or 60) and/or gym days. The engine sizes the week from them.",
			{
				days: { type: "array", items: dayEnum, minItems: 1, maxItems: 7 },
				minutes: { type: "integer", enum: [20, 30, 45, 60] },
				gymDays: { type: "array", items: dayEnum, maxItems: 7 },
				rationale,
			},
			["rationale"],
		),
		run: (a, ctx) => {
			const idx = (v: unknown) =>
				Array.isArray(v)
					? v.map((d) => DAYS.indexOf(d as (typeof DAYS)[number]))
					: undefined;
			return propose(
				{
					kind: "health_schedule",
					days: idx(a.days),
					minutes: a.minutes,
					gymDays: idx(a.gymDays),
				},
				a.rationale,
				ctx,
			);
		},
	},
};

export const HEALTH_TOOL_SPECS = Object.values(HEALTH_TOOLS).map((t) => t.spec);

/** The tools for this user's goal. */
export const toolsFor = (data: CoachData): Record<string, Tool> =>
	data.health ? HEALTH_TOOLS : TOOLS;
