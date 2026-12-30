// Coach tools. Read tools return summaries and engine numbers, never raw dumps (03 §2.3). Write
// tools only create drafts: the engine validates them and the user applies or rejects them in
// the app; the model can never change the plan itself. Every tool reads only the current
// user's data (src/server/context.ts), and drafts belong to the current user.
import { asc, gte, isNotNull, isNull } from "drizzle-orm";

import { z } from "zod";
import { db } from "#/db/index.ts";
import { sessions } from "#/db/schema/index.ts";
import { MAIN_LIFT_EXERCISE } from "#/engine/comeback.ts";
import { SIGNAL_TEXT } from "#/engine/fatigue.ts";
import { e1rmPoints, type LiftState } from "#/engine/progression.ts";
import { readinessLevel, readinessScore } from "#/engine/readiness.ts";
import { isoOf, localDay, startOfDay, weekOf } from "#/engine/run/days.ts";
import { addedKg, isBodyweightLoad } from "#/engine/settings.ts";
import type { Period } from "#/engine/stats.ts";
import {
	formatSeconds,
	heldOf,
	isTimedSet,
	timedPlanText,
	tonnageOf,
} from "#/engine/timed.ts";
import { liftTrend, plateauCheck } from "#/engine/trend.ts";
import type { DraftPayload } from "#/engine/validate.ts";
import type {
	EngineDto,
	HealthDto,
	ProgrammeDto,
	RoutineExerciseDto,
} from "#/lib/api-types.ts";
import { ctxFor, prescriptionFor, timedSets } from "#/lib/workout.ts";
import { mineAnd } from "../context.ts";
import { createDraft, draftPayload, validateCtx } from "../drafts.ts";
import {
	engineState,
	exerciseInfos,
	liftStates,
	recentCheckins,
	weeklyVolume,
} from "../engine.ts";
import { listExercises } from "../exercises.ts";
import { goalOf } from "../goal.ts";
import { healthToday } from "../health.ts";
import { performanceSummary } from "../history.ts";
import { activeConfig, activeProgramme, calendarWeek } from "../programme.ts";
import { countedSets } from "../records.ts";
import { userTz } from "../run/runs.ts";
import { getSettings } from "../settings.ts";
import { liftChanges } from "../stats.ts";
import type { ToolSpec } from "./client.ts";
import { RUN_READ_TOOLS } from "./run-tools.ts";

const DAY = 86_400_000;
/** The stretch lift trends are read over. */
const TREND_PERIOD: Period = "3m";
const r1 = (n: number | null | undefined) =>
	n == null ? null : Math.round(n * 10) / 10;

/** Data shared by the tools of one turn (loaded once), as it stood at `now`. */
export type CoachData = {
	now: number;
	/** The user's time zone: days and weeks are theirs, not UTC's. */
	tz: string;
	states: Record<string, LiftState>;
	programme: ProgrammeDto | null;
	engine: EngineDto;
	infos: ReturnType<typeof exerciseInfos>;
	name: (id: string) => string;
	/** The Health & energy week; null for the strength-first goal. */
	health: HealthDto | null;
};

export function loadCoachData(now = Date.now()): CoachData {
	const states = liftStates(now);
	const programme = activeProgramme(now, now);
	const infos = exerciseInfos();
	const engine = engineState({
		now,
		states,
		programme,
		config: activeConfig(),
		infos,
	});
	return {
		now,
		tz: userTz(),
		states,
		programme,
		engine,
		infos,
		name: (id) => infos.get(id)?.name ?? id,
		health: healthToday(now),
	};
}

export type ToolCtx = { data: CoachData; conversationId: string | null };
export type Tool = {
	spec: ToolSpec;
	write?: boolean;
	run: (args: Record<string, unknown>, ctx: ToolCtx) => unknown;
};

export const fn = (
	name: string,
	description: string,
	properties: Record<string, unknown> = {},
	required: string[] = [],
): ToolSpec => ({
	type: "function",
	function: {
		name,
		description,
		parameters: {
			type: "object",
			properties,
			required,
			additionalProperties: false,
		},
	},
});

// --- read tools ---------------------------------------------------------------------------

function overview({ data }: ToolCtx) {
	const p = data.programme;
	const week = p?.weeks.find((w) => w.week === p.currentWeek);
	// This calendar week's lifting days and the plan's workouts, not the programme week's sessions (the
	// two drift apart as soon as a session shifts).
	const cal = p
		? calendarWeek(p, weekOf(localDay(data.now, data.tz)), data.now)
		: null;
	const last = data.engine.checkins.at(-1);
	return {
		programme: p
			? {
					name: p.name,
					daysPerWeek: p.daysPerWeek,
					currentWeek: p.currentWeek,
					totalWeeks: p.weeks.at(-1)?.week ?? null,
					phase: week
						? week.reactiveDeload
							? "deload (reactive)"
							: week.phase
						: "finished",
					sessionsDoneThisWeek: cal?.done ?? 0,
					otherWorkoutsThisWeek: cal?.other ?? 0,
					liftingDaysSoFarThisWeek: cal?.planned ?? 0,
					planShiftedDays: p.shiftDays,
				}
			: null,
		deload: {
			recommended:
				data.engine.deload.recommend && !data.engine.deload.dismissed,
			agreeingSignals: data.engine.deload.signals
				.filter((s) => s.hit)
				.map((s) => SIGNAL_TEXT[s.code]),
		},
		plateaus: data.engine.plateaus.map((x) => ({
			exercise: data.name(x.exerciseId),
			exerciseId: x.exerciseId,
			e1rmKg: r1(x.current),
			slopePctPerWeek: r1(x.slopePctWk),
		})),
		painFlags: data.engine.painFlags.map((f) => ({
			region: f.region,
			level: f.level,
		})),
		lastCheckin: last
			? {
					daysAgo: Math.floor((data.now - last.at) / DAY),
					score: r1(readinessScore(last)),
				}
			: null,
	};
}

function history(args: { weeks?: number }, { data }: ToolCtx) {
	const weeks = Math.min(12, Math.max(1, Math.round(args.weeks ?? 4)));
	const first = weekOf(localDay(data.now, data.tz)) - (weeks - 1) * 7;
	const from = startOfDay(first, data.tz);
	const rows = countedSets().filter(
		(r) => r.startedAt >= from && r.setType !== "warmup",
	);
	const titles = new Map(
		db
			.select({ id: sessions.id, title: sessions.title })
			.from(sessions)
			.where(
				mineAnd(
					sessions,
					isNull(sessions.deletedAt),
					isNotNull(sessions.endedAt),
					gte(sessions.startedAt, from),
				),
			)
			.orderBy(asc(sessions.startedAt))
			.all()
			.map((s) => [s.id, s.title]),
	);
	const out = [];
	for (let w = 0; w < weeks; w++) {
		const monday = first + w * 7;
		const start = startOfDay(monday, data.tz);
		const end = startOfDay(monday + 7, data.tz);
		const inWeek = rows.filter(
			(r) => r.startedAt >= start && r.startedAt < end,
		);
		const byEx = new Map<string, typeof inWeek>();
		for (const r of inWeek)
			byEx.set(r.exerciseId, [...(byEx.get(r.exerciseId) ?? []), r]);
		out.push({
			weekStarting: isoOf(monday),
			sessions: [...new Set(inWeek.map((r) => r.sessionId))].map(
				(id) => titles.get(id) ?? "Session",
			),
			workingSets: inWeek.length,
			// Holds and carries add sets, never kg.
			tonnageKg: Math.round(
				tonnageOf(inWeek, (r) => data.infos.get(r.exerciseId)),
			),
			exercises: [...byEx].map(([id, xs]) =>
				weekExerciseSummary(
					data.name(id),
					xs,
					xs.some((r) => isTimedSet(r, data.infos.get(id))),
					isBodyweightLoad(data.infos.get(id)),
				),
			),
		});
	}
	return { weeks: out };
}

type CoachSet = {
	weightKg: number | null;
	reps: number | null;
	rpe: number | null;
	rir: number | null;
	seconds?: number | null;
	e1rmKg: number | null;
};

/**
 * One exercise's working sets in a week, for the coach. Lifts: the heaviest set as
 * "80 kg × 8 @RIR 2" and the best e1RM. Bodyweight work (`bodyweight`): the set with the most
 * weight added, then the most reps, as "bodyweight × 12 @RIR 2" or "bodyweight +10 kg × 8".
 * Holds and carries (`timed`): sets and hold times in seconds, never kg × reps, RIR or e1RM (a
 * stored RIR on a hold is ignored).
 */
export function weekExerciseSummary(
	exercise: string,
	xs: readonly CoachSet[],
	timed: boolean,
	bodyweight = false,
) {
	if (timed) {
		const held = heldOf(xs.map((x) => ({ ...x, setType: "working" })));
		return {
			exercise,
			sets: xs.length,
			timed: true,
			holds: held.map(formatSeconds),
			longestHold: held.length ? formatSeconds(Math.max(...held)) : null,
		};
	}
	const effort = (r: CoachSet) =>
		r.rpe != null ? ` @RPE ${r.rpe}` : r.rir != null ? ` @RIR ${r.rir}` : "";
	const best = Math.max(0, ...xs.map((r) => r.e1rmKg ?? 0));
	if (bodyweight) {
		const top = xs.reduce((m, r) =>
			((addedKg(r.weightKg) ?? 0) - (addedKg(m.weightKg) ?? 0) ||
				(r.reps ?? 0) - (m.reps ?? 0)) > 0
				? r
				: m,
		);
		const added = addedKg(top.weightKg);
		return {
			exercise,
			sets: xs.length,
			topSet: `bodyweight${added != null ? ` +${added} kg` : ""} × ${top.reps}${effort(top)}`,
			bestE1rmKg: best > 0 ? r1(best) : null,
		};
	}
	const top = xs.reduce(
		(m, r) => ((r.weightKg ?? 0) > (m.weightKg ?? 0) ? r : m),
		xs[0],
	);
	return {
		exercise,
		sets: xs.length,
		topSet:
			top.weightKg != null
				? `${top.weightKg} kg × ${top.reps}${effort(top)}`
				: `${top.reps} reps`,
		bestE1rmKg: best > 0 ? r1(best) : null,
	};
}

/**
 * A programme item for the coach: "Bench Press [id] 3×6–8 @RIR 2", or for a hold or carry
 * (`seconds`, its target per set) "Plank [Plank] 3×30 s (timed hold: seconds, no reps or RIR)".
 */
export function planItemText(
	name: string,
	e: Pick<
		RoutineExerciseDto,
		"exerciseId" | "sets" | "repMin" | "repMax" | "targetRir" | "targetLoadKg"
	>,
	seconds: number | null,
): string {
	if (seconds != null)
		return `${name} [${e.exerciseId}] ${timedPlanText(e.sets, seconds).replace(" × ", "×")} (timed hold: seconds, no reps or RIR)`;
	return `${name} [${e.exerciseId}] ${e.sets}×${e.repMin}${e.repMax !== e.repMin ? `–${e.repMax}` : ""}${e.targetRir != null ? ` @RIR ${e.targetRir}` : ""}${e.targetLoadKg != null ? ` ${e.targetLoadKg} kg` : ""}`;
}

function trends(args: { exerciseIds?: string[] }, { data }: ToolCtx) {
	const ids = args.exerciseIds?.length
		? args.exerciseIds
		: [
				...new Set([
					...Object.values(MAIN_LIFT_EXERCISE),
					...(data.programme?.sessions.flatMap((s) =>
						s.exercises
							.filter((e) => e.role !== "accessory")
							.map((e) => e.exerciseId),
					) ?? []),
				]),
			];
	const ctx = ctxFor(
		{
			settings: getSettings(),
			exercises: listExercises(),
			lastPerformance: {},
			recentE1rms: {},
			programme: data.programme,
			liftStates: data.states,
			goal: goalOf().goal,
		},
		data.programme?.sessions.find((s) => !s.doneSessionId)?.id ?? null,
		data.now,
	);
	const lifts = ids.filter((id) => data.states[id]).slice(0, 12);
	const changes = liftChanges(
		// Added weight on bodyweight work is no estimate of a max.
		lifts.filter((id) => !isBodyweightLoad(data.infos.get(id))),
		TREND_PERIOD,
		data.now,
	);
	return {
		lifts: lifts.map((id) => {
			const state = data.states[id];
			const pts = e1rmPoints(state);
			const t = liftTrend(pts, data.now);
			const change = changes.get(id);
			const p = plateauCheck({
				points: pts,
				now: data.now,
				deloadAts: state.exposures
					.filter((e) => e.mode === "deload")
					.map((e) => e.at),
				adherence: null,
			});
			const next = data.programme?.sessions
				.filter((s) => !s.doneSessionId)
				.flatMap((s) => s.exercises)
				.find((e) => e.exerciseId === id);
			return {
				exercise: data.name(id),
				exerciseId: id,
				currentE1rmKg: r1(t.current),
				bestE1rmKg: r1(Math.max(0, ...pts.map((x) => x.e1rm))),
				trendPctPerWeek:
					change?.status === "ok" ? r1(change.pct / change.weeks) : null,
				trendOverWeeks: change?.status === "ok" ? change.weeks : null,
				ordinaryWeeksNeededForTrend:
					change?.status === "weeks" ? change.more : null,
				sessionsIn6Weeks: t.n,
				plateau: p.plateau,
				notPlateauBecause: p.because,
				lpStalls: state.stalls,
				lastMode: state.exposures.at(-1)?.mode ?? null,
				nextPrescription: next ? prescriptionFor(ctx, id, next).text : null,
			};
		}),
		note: "currentE1rmKg is the best of the last three weeks with the lift. trendPctPerWeek leaves out ramp-in and deload weeks, where loads are held back on purpose; when it is null there is no trend yet, so don't call the lift rising or falling. There is no forecast: if asked, say what the trend is and don't predict a number.",
	};
}

function plan(args: { weeks?: number }, { data }: ToolCtx) {
	const p = data.programme;
	if (!p) return { programme: null, note: "No active programme." };
	const n = Math.min(4, Math.max(1, Math.round(args.weeks ?? 2)));
	const from = p.currentWeek ?? p.weeks.at(-1)?.week ?? 1;
	// Holds and carries: the seconds the logger will plan, from last time's holds.
	let last: ReturnType<typeof performanceSummary>["lastPerformance"] | null =
		null;
	const secondsFor = (exerciseId: string, week: number) => {
		if (!data.infos.get(exerciseId)?.timed) return null;
		last ??= performanceSummary().lastPerformance;
		const phase = p.weeks.find((w) => w.week === week)?.phase ?? null;
		return (
			timedSets({ lastPerformance: last, phase }, exerciseId, 1).sets[0]
				?.seconds ?? null
		);
	};
	return {
		name: p.name,
		daysPerWeek: p.daysPerWeek,
		currentWeek: p.currentWeek,
		weeklyDirectSetTargets: p.targets,
		weeks: p.weeks
			.filter((w) => w.week >= from && w.week < from + n)
			.map((w) => ({
				week: w.week,
				phase: w.reactiveDeload ? "deload (reactive)" : w.phase,
				sessions: p.sessions
					.filter((s) => s.week === w.week)
					.map((s) => ({
						day: s.day,
						title: s.name,
						done: Boolean(s.doneSessionId),
						exercises: s.exercises.map((e) =>
							planItemText(
								data.name(e.exerciseId),
								e,
								secondsFor(e.exerciseId, w.week),
							),
						),
					})),
			})),
	};
}

function volume(args: { weeksAgo?: number }, { data }: ToolCtx) {
	const ago = Math.min(8, Math.max(0, Math.round(args.weeksAgo ?? 0)));
	const monday = weekOf(localDay(data.now, data.tz)) - ago * 7;
	const rows = weeklyVolume(
		startOfDay(monday, data.tz),
		startOfDay(monday + 7, data.tz),
		// Past weeks show sets only.
		ago === 0 && data.programme
			? calendarWeek(data.programme, monday, data.now).targets
			: null,
		data.infos,
	);
	return {
		weekStarting: isoOf(monday),
		note: "Hard sets (RIR ≤ 4) of exercises that train the group directly, the same sets the weekly targets count. Work where a muscle only helps isn't included: triceps in a bench press, for example.",
		groups: rows
			.filter((r) => r.done > 0 || r.target > 0)
			.map((r) => ({
				group: r.group,
				hardSets: r.done,
				target: r.target || null,
				status: r.level,
			})),
	};
}

function checkins(args: { days?: number }, { data }: ToolCtx) {
	const days = Math.min(56, Math.max(1, Math.round(args.days ?? 14)));
	const all = recentCheckins(data.now, days + 28);
	const fb = db
		.select({
			at: sessions.startedAt,
			title: sessions.title,
			f: sessions.muscleFeedback,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.muscleFeedback),
				gte(sessions.startedAt, data.now - days * DAY),
			),
		)
		.all();
	return {
		scale:
			"sleep 1–5 (5 great); soreness and stress 1–5 (5 worst); muscle soreness/pump 0–3",
		checkins: all
			.filter((c) => c.at >= data.now - days * DAY)
			.map((c) => ({
				date: isoOf(localDay(c.at, data.tz)),
				sleep: c.sleep,
				soreness: c.soreness,
				stress: c.stress,
				readiness: readinessLevel(
					c,
					all.filter((e) => e.at < c.at),
				).level,
			})),
		muscleFeedback: fb.map((s) => ({
			date: isoOf(localDay(s.at, data.tz)),
			session: s.title,
			groups: s.f,
		})),
	};
}

function search(args: { query?: string; group?: string }, { data }: ToolCtx) {
	const words = String(args.query ?? "")
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean);
	return {
		exercises: [...data.infos.values()]
			.filter((e) => !e.archived)
			.filter((e) =>
				words.every(
					(w) =>
						e.name.toLowerCase().includes(w) || e.id.toLowerCase().includes(w),
				),
			)
			.filter((e) => !args.group || e.group === args.group)
			.slice(0, 10)
			.map((e) => ({
				id: e.id,
				name: e.name,
				mechanic: e.mechanic,
				primary: e.primary,
				group: e.group,
			})),
	};
}

// --- write tools (drafts) -----------------------------------------------------------------

export function propose(payload: unknown, rationale: unknown, ctx: ToolCtx) {
	const parsed = draftPayload.safeParse(payload);
	if (!parsed.success)
		return {
			error: `Invalid draft: ${parsed.error.issues[0]?.message ?? "bad shape"}`,
		};
	const d = createDraft({
		source: "coach",
		payload: parsed.data as DraftPayload,
		rationale: String(rationale ?? "").slice(0, 600),
		conversationId: ctx.conversationId,
		// Health drafts check against the week as of this turn.
		...(ctx.data.health ? { ctx: validateCtx(undefined, ctx.data.now) } : {}),
	});
	return {
		draftId: d.id,
		status: d.status,
		violations: d.validation.violations.map((v) => v.message),
		warnings: d.validation.warnings,
		note:
			d.status === "pending"
				? "Draft saved. The user reviews and applies or rejects it in the app."
				: "Blocked by the engine's limits; explain why or propose something within them.",
	};
}

const itemSchema = {
	type: "object",
	properties: {
		exerciseId: { type: "string" },
		sets: { type: "integer" },
		repMin: { type: "integer" },
		repMax: { type: "integer" },
		targetRir: { type: "number" },
	},
	required: ["exerciseId", "sets", "repMin", "repMax", "targetRir"],
	additionalProperties: false,
};
export const rationale = {
	type: "string",
	description: "One or two sentences for the user: why.",
};

export const TOOLS: Record<string, Tool> = {
	get_overview: {
		spec: fn(
			"get_overview",
			"Programme status this week, deload recommendation, plateaued lifts, pain flags and the last readiness check-in.",
		),
		run: (_a, ctx) => overview(ctx),
	},
	get_training_history: {
		spec: fn(
			"get_training_history",
			"Per-week summary of logged training: sessions, working sets, tonnage, and per exercise the top set and best e1RM.",
			{ weeks: { type: "integer", minimum: 1, maximum: 12 } },
		),
		run: (a, ctx) => history(a as { weeks?: number }, ctx),
	},
	get_lift_trends: {
		spec: fn(
			"get_lift_trends",
			"e1RM trend per lift from the engine: current and best e1RM, %/week, plateau status, LP stalls and the next prescription. Defaults to the main lifts and programme compounds.",
			{
				exerciseIds: { type: "array", items: { type: "string" }, maxItems: 12 },
			},
		),
		run: (a, ctx) => trends(a as { exerciseIds?: string[] }, ctx),
	},
	get_plan: {
		spec: fn(
			"get_plan",
			"The programme's upcoming weeks: phases, sessions, exercises with ids, sets × reps @RIR (holds and carries: sets × seconds), and weekly direct-set targets.",
			{ weeks: { type: "integer", minimum: 1, maximum: 4 } },
		),
		run: (a, ctx) => plan(a as { weeks?: number }, ctx),
	},
	get_weekly_volume: {
		spec: fn(
			"get_weekly_volume",
			"Hard sets per muscle group for a week against the targets.",
			{ weeksAgo: { type: "integer", minimum: 0, maximum: 8 } },
		),
		run: (a, ctx) => volume(a as { weeksAgo?: number }, ctx),
	},
	get_checkins: {
		spec: fn(
			"get_checkins",
			"Readiness check-ins (sleep, soreness, stress) and end-of-session muscle soreness/pump.",
			{ days: { type: "integer", minimum: 1, maximum: 56 } },
		),
		run: (a, ctx) => checkins(a as { days?: number }, ctx),
	},
	search_exercises: {
		spec: fn(
			"search_exercises",
			"Find exercise ids by name words, optionally within a muscle group (chest, back, shoulders, quads, hamstrings, glutes, biceps, triceps, calves, abs).",
			{ query: { type: "string" }, group: { type: "string" } },
			["query"],
		),
		run: (a, ctx) => search(a as { query?: string; group?: string }, ctx),
	},
	propose_new_routine: {
		write: true,
		spec: fn(
			"propose_new_routine",
			"Draft a new standalone strength routine (not scheduled). The user applies or rejects it.",
			{
				name: { type: "string" },
				exercises: {
					type: "array",
					items: itemSchema,
					minItems: 1,
					maxItems: 10,
				},
				rationale,
			},
			["name", "exercises", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{ kind: "new_routine", name: a.name, exercises: a.exercises },
				a.rationale,
				ctx,
			),
	},
	propose_exercise_change: {
		write: true,
		spec: fn(
			"propose_exercise_change",
			"Draft a change to one exercise everywhere in the remaining programme: sets per session, rep range, target RIR, or a fixed load (null clears it). Deload weeks keep their reduced plan; nothing can get harder (more sets, more load or fewer reps in reserve) while ramp-in weeks remain.",
			{
				exerciseId: { type: "string" },
				changes: {
					type: "object",
					properties: {
						sets: { type: "integer" },
						repMin: { type: "integer" },
						repMax: { type: "integer" },
						targetRir: { type: "number" },
						targetLoadKg: { type: ["number", "null"] },
					},
					additionalProperties: false,
				},
				rationale,
			},
			["exerciseId", "changes", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{
					kind: "tweak_exercise",
					exerciseId: a.exerciseId,
					changes: a.changes,
				},
				a.rationale,
				ctx,
			),
	},
	propose_swap: {
		write: true,
		spec: fn(
			"propose_swap",
			"Draft swapping one exercise for another in the same muscle group across the remaining programme.",
			{
				fromExerciseId: { type: "string" },
				toExerciseId: { type: "string" },
				rationale,
			},
			["fromExerciseId", "toExerciseId", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{
					kind: "swap_exercise",
					fromExerciseId: a.fromExerciseId,
					toExerciseId: a.toExerciseId,
				},
				a.rationale,
				ctx,
			),
	},
	get_run_plan: {
		spec: fn(
			"get_run_plan",
			"The run plan: goal, walk-run step or weekly running time, this week's runs (key, type, date, minutes, status and why), lifting days on the same calendar, calendar warnings, the pain gate (green/amber/red, rest days, physio prompt), easy heart rate and the realistic timeline.",
		),
		run: () => RUN_READ_TOOLS.runPlanSummary(),
	},
	get_run_history: {
		spec: fn(
			"get_run_history",
			"Logged runs and weekly running load next to lifting sets: per week minutes, km and leg sets; per run distance, time, pace, heart rate, cadence, RPE and pain gate.",
			{ weeks: { type: "integer", minimum: 1, maximum: 12 } },
		),
		run: (a) => RUN_READ_TOOLS.runHistory(a as { weeks?: number }),
	},
	get_pain_trend: {
		spec: fn(
			"get_pain_trend",
			"Pain check-ins after runs and the next morning (0–10, area, limp, swelling) with the gate counts and the usual baseline.",
			{ days: { type: "integer", minimum: 1, maximum: 56 } },
		),
		run: (a) => RUN_READ_TOOLS.painTrend(a as { days?: number }),
	},
	get_health_metrics: {
		spec: fn(
			"get_health_metrics",
			"Daily metrics from the Garmin watch (resting HR, HRV, sleep, Body Battery, VO2max): latest and average. Empty without a Garmin connection.",
			{ days: { type: "integer", minimum: 1, maximum: 28 } },
		),
		run: (a) => RUN_READ_TOOLS.health(a as { days?: number }),
	},
	propose_move_run: {
		write: true,
		spec: fn(
			"propose_move_run",
			"Draft moving one of this week's planned runs (key from get_run_plan) to another day this week. The engine blocks moves that break the calendar rules.",
			{
				key: { type: "string" },
				toDate: { type: "string", description: "YYYY-MM-DD" },
				rationale,
			},
			["key", "toDate", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{ kind: "move_run", key: a.key, toDate: a.toDate },
				a.rationale,
				ctx,
			),
	},
	propose_run_goal: {
		write: true,
		spec: fn(
			"propose_run_goal",
			"Draft changing the running goal (run30, 5k, 10k, half, marathon) and optionally the race date. The engine blocks race dates earlier than the plan can safely reach.",
			{
				goal: {
					type: "string",
					enum: ["run30", "5k", "10k", "half", "marathon"],
				},
				raceDate: {
					type: ["string", "null"],
					description: "YYYY-MM-DD or null",
				},
				rationale,
			},
			["goal", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{ kind: "run_goal", goal: a.goal, raceDate: a.raceDate ?? null },
				a.rationale,
				ctx,
			),
	},
	propose_run_type: {
		write: true,
		spec: fn(
			"propose_run_type",
			"Draft changing one of this week's planned runs to another type (walk_run, easy, strides, quality, long), optionally shorter (minutes). Never longer than the plan or the single-run cap; harder types need green pain checks and the unlock.",
			{
				key: { type: "string" },
				type: {
					type: "string",
					enum: ["walk_run", "easy", "strides", "quality", "long"],
				},
				minutes: { type: "integer", minimum: 10, maximum: 180 },
				rationale,
			},
			["key", "type", "rationale"],
		),
		run: (a, ctx) =>
			propose(
				{ kind: "run_type", key: a.key, type: a.type, minutes: a.minutes },
				a.rationale,
				ctx,
			),
	},
	propose_days_per_week: {
		write: true,
		spec: fn(
			"propose_days_per_week",
			"Draft changing training days per week (3–6) from next week; deloads stay where they are.",
			{ days: { type: "integer", minimum: 3, maximum: 6 }, rationale },
			["days", "rationale"],
		),
		run: (a, ctx) =>
			propose({ kind: "days_per_week", days: a.days }, a.rationale, ctx),
	},
};

export const TOOL_SPECS = Object.values(TOOLS).map((t) => t.spec);

export function runTool(
	name: string,
	rawArgs: string,
	ctx: ToolCtx,
	tools: Record<string, Tool> = TOOLS,
): unknown {
	const tool = tools[name];
	if (!tool) return { error: `Unknown tool ${name}` };
	let args: Record<string, unknown>;
	try {
		args = rawArgs
			? z.record(z.string(), z.unknown()).parse(JSON.parse(rawArgs))
			: {};
	} catch {
		return { error: "Arguments must be a JSON object." };
	}
	try {
		return tool.run(args, ctx);
	} catch (err) {
		return { error: (err as Error).message.slice(0, 200) };
	}
}
