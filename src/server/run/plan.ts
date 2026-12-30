// The run plan service: stores the goal and settings, replays the engine over the logged runs
// and check-ins (src/engine/run/*), and merges the week with the lifting programme on one
// calendar. Nothing about the plan's progress is stored; it is recomputed on every read.
import { desc, eq, gt, gte, inArray, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	coachDrafts,
	painFlags,
	type RunPlanConfig,
	runPlans,
	sessions,
} from "#/db/schema/index.ts";
import type { DayAdjustment } from "#/engine/health/checkin.ts";
import { healthMode, modeNotes } from "#/engine/health/profile.ts";
import { readinessLevel } from "#/engine/readiness.ts";
import type { ReviewRunning } from "#/engine/review.ts";
import { spikeOf } from "#/engine/run/caps.ts";
import {
	dayOf,
	isoOf,
	localDay,
	startOfDay,
	weekday,
	weekOf,
} from "#/engine/run/days.ts";
import { type Gate, gateOf, type PainArea } from "#/engine/run/pain-gate.ts";
import {
	GOAL_ORDER,
	type Goal,
	greenFor,
	isStepBackWeek,
	levelOf,
	type Override,
	type PlannedRun,
	type PlanSettings,
	QUALITY_AFTER_WEEKS,
	type Reason,
	type RunEvent,
	type RunState,
	type RunType,
	replay,
	STRIDES_AFTER_WEEKS,
	specFor,
	timeline,
	WALK_RUN,
	weekRuns,
	weekTarget,
} from "#/engine/run/plan.ts";
import {
	type CalRun,
	DEFAULT_LIFT_WEEKDAYS,
	isHeavyLower,
	type LiftDay,
	scheduleWeek,
} from "#/engine/run/schedule.ts";
import { coverage } from "#/engine/run/strength.ts";
import {
	type RunCtx,
	type RunDraftPayload,
	validateRunDraft,
} from "#/engine/run/validate-run.ts";
import { tr } from "#/i18n/locale.ts";
import type {
	CheckinDue,
	ProgrammeDto,
	RunDetailDto,
	RunDto,
	RunningDto,
	RunPlanDto,
} from "#/lib/api-types.ts";
import { extraOf } from "#/lib/extra.ts";
import { mineAnd, owned, uid } from "../context.ts";
import { runDayAdjustment } from "../daily-checkin.ts";
import { exerciseInfos, recentCheckins, volumeLoad } from "../engine.ts";
import {
	goalOf,
	healthLiftDays,
	healthWalkedRuns,
	replanHealthWeek,
} from "../goal.ts";
import { HttpError } from "../http.ts";
import {
	activeConfig,
	activeProgramme,
	liftWeekdaysFor,
} from "../programme.ts";
import { garminStatus } from "./garmin.ts";
import { allRuns, runDetail, syncGateFlag, userTz } from "./runs.ts";

const DAY = 86_400_000;
const LEG_REGIONS = new Set(["knee", "hip", "ankle", "whole_body"]);

// --- the stored plan ---------------------------------------------------------------------

const weekdays = z.array(z.number().int().min(0).max(6)).max(7);

export const runPlanInput = z.object({
	goal: z.enum(GOAL_ORDER as [Goal, ...Goal[]]),
	startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	raceDate: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.nullable()
		.default(null),
	startPhase: z.enum(["walk_run", "continuous"]).default("walk_run"),
	startStep: z
		.number()
		.int()
		.min(0)
		.max(WALK_RUN.length - 1)
		.default(0),
	painBaseline: z.number().int().min(0).max(10).default(0),
	hrMax: z.number().int().min(120).max(230).nullable().default(null),
	liftWeekdays: weekdays.optional(),
	runWeekdays: weekdays.default([]),
	/** 02 §8.5 can_start_running(): the readiness checks, all confirmed. */
	ready: z.literal(true),
});

export const runSettingsInput = z
	.object({
		goal: z.enum(GOAL_ORDER as [Goal, ...Goal[]]),
		raceDate: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.nullable(),
		painBaseline: z.number().int().min(0).max(10),
		hrMax: z.number().int().min(120).max(230).nullable(),
		liftWeekdays: weekdays,
		runWeekdays: weekdays,
	})
	.partial();

type PlanRow = typeof runPlans.$inferSelect;

function activeRow(): PlanRow | null {
	return (
		db
			.select()
			.from(runPlans)
			.where(mineAnd(runPlans, eq(runPlans.status, "active")))
			.orderBy(desc(runPlans.createdAt))
			.limit(1)
			.get() ?? null
	);
}

const toPlanDto = (r: PlanRow): RunPlanDto => ({
	id: r.id,
	goal: r.goal as Goal,
	startDate: r.startDate,
	raceDate: r.raceDate,
	config: r.config,
});

export function activeRunPlan(): RunPlanDto | null {
	const r = activeRow();
	return r ? toPlanDto(r) : null;
}

function defaultLiftDays(programme: ProgrammeDto | null): number[] {
	return (
		DEFAULT_LIFT_WEEKDAYS[programme?.daysPerWeek ?? 3] ??
		DEFAULT_LIFT_WEEKDAYS[3]
	);
}

const settingsOf = (p: RunPlanDto): PlanSettings => ({
	goal: p.goal,
	startDay: dayOf(p.startDate),
	startPhase: p.config.startPhase,
	startStep: p.config.startStep,
	raceDay: p.raceDate ? dayOf(p.raceDate) : null,
});

export function createRunPlan(input: z.infer<typeof runPlanInput>): RunPlanDto {
	const settings: PlanSettings = {
		goal: input.goal,
		startDay: dayOf(input.startDate),
		startPhase: input.startPhase,
		startStep:
			input.startPhase === "continuous" ? WALK_RUN.length - 1 : input.startStep,
		raceDay: input.raceDate ? dayOf(input.raceDate) : null,
	};
	checkRace(settings);
	const config: RunPlanConfig = {
		startStep: settings.startStep,
		startPhase: input.startPhase,
		painBaseline: input.painBaseline,
		hrMax: input.hrMax,
		liftWeekdays: input.liftWeekdays ?? defaultLiftDays(activeProgramme()),
		runWeekdays: input.runWeekdays,
		overrides: {},
	};
	const id = crypto.randomUUID();
	db.transaction((tx) => {
		tx.update(runPlans)
			.set({ status: "archived", updatedAt: Date.now() })
			.where(mineAnd(runPlans, eq(runPlans.status, "active")))
			.run();
		tx.insert(runPlans)
			.values({
				id,
				userId: uid(),
				goal: input.goal,
				startDate: input.startDate,
				raceDate: input.raceDate,
				config,
			})
			.run();
	});
	// The Health & energy week draws its walk-run sessions from this plan.
	replanHealthWeek();
	return activeRunPlan() as RunPlanDto;
}

/** A race earlier than the plan can safely reach is refused (02 §5 timelines). */
function checkRace(settings: PlanSettings, s?: RunState) {
	if (settings.raceDay == null) return;
	const today = localDay(Date.now(), userTz());
	if (settings.raceDay <= today)
		throw new HttpError(400, "The race date must be in the future.");
	const state = s ?? replay({ plan: settings, runs: [], today });
	const t = timeline(settings, state, Math.max(today, settings.startDay));
	if (t.raceOk === false)
		throw new HttpError(
			400,
			`That race is earlier than the plan can safely get there. Earliest: ${isoOf(t.raceEarliestDay)}.`,
		);
}

function saveConfig(
	id: string,
	config: RunPlanConfig,
	extra: Partial<PlanRow> = {},
) {
	db.update(runPlans)
		.set({ config, updatedAt: Date.now(), ...extra })
		.where(owned(runPlans, id))
		.run();
}

export function updateRunSettings(
	patch: z.infer<typeof runSettingsInput>,
): RunPlanDto {
	const p = activeRunPlan();
	if (!p) throw new HttpError(409, "no run plan");
	const { goal = p.goal, raceDate = p.raceDate, ...rest } = patch;
	// With a programme its lifting days are the only ones (moved from Today's week strip); the
	// plan's own are kept for running without one.
	const { liftWeekdays, ...others } = rest;
	const config = activeConfig() ? others : rest;
	const extra: Partial<PlanRow> = {};
	// A goal or race change keeps the progress so far and passes the same checks as a coach draft.
	if (goal !== p.goal || raceDate !== p.raceDate) {
		const v = validateRunDraft({ kind: "run_goal", goal, raceDate }, runCtx());
		if (!v.ok)
			throw new HttpError(400, v.violations.map((x) => x.message).join(" "));
		extra.goal = goal;
		extra.raceDate = raceDate;
	}
	saveConfig(p.id, { ...p.config, ...config }, extra);
	replanHealthWeek();
	return activeRunPlan() as RunPlanDto;
}

export function archiveRunPlan(): void {
	db.update(runPlans)
		.set({ status: "archived", updatedAt: Date.now() })
		.where(mineAnd(runPlans, eq(runPlans.status, "active")))
		.run();
	replanHealthWeek();
}

// --- replay ------------------------------------------------------------------------------

type Events = { runs: RunDto[]; events: RunEvent[] };

/** Every run with its gate (after-run + next-morning check-ins against the baseline). */
function eventsOf(runs: readonly RunDto[], baseline: number): Events {
	const trend: { day: number; score: number }[] = [];
	const out: RunDto[] = [];
	const events: RunEvent[] = [];
	for (const r of runs) {
		const after = r.checkins.find((c) => c.kind === "after_run") ?? null;
		const morning = r.checkins.find((c) => c.kind === "next_morning") ?? null;
		const g = gateOf({
			after,
			morning: morning
				? {
						score: morning.score,
						area: morning.area,
						limp: morning.limp,
						swelling: morning.swelling,
					}
				: null,
			baseline,
			trend: [...trend],
			day: r.day,
		});
		if (after) trend.push({ day: r.day, score: after.score });
		out.push({
			...r,
			gate: g
				? { gate: g.gate, provisional: g.provisional, codes: g.codes }
				: null,
		});
		events.push({
			id: r.id,
			day: r.day,
			minutes: r.durationS / 60,
			km: r.distanceM == null ? null : r.distanceM / 1000,
			rpe: r.rpe,
			gate: g?.gate ?? null,
			area: g?.area ?? null,
		});
	}
	return { runs: out, events };
}

/** Weeks (Monday day numbers) in which lifting added leg sets (02 §3.2 rule 5). */
function legRaiseWeeks(tz: string): number[] {
	const infos = exerciseInfos();
	const legs = new Set(["quads", "hamstrings", "glutes", "calves"]);
	const rows = db
		.select({
			kind: coachDrafts.kind,
			payload: coachDrafts.payload,
			at: coachDrafts.decidedAt,
		})
		.from(coachDrafts)
		.where(
			mineAnd(
				coachDrafts,
				eq(coachDrafts.status, "applied"),
				inArray(coachDrafts.kind, [
					"runner_strength",
					"tweak_exercise",
					"new_routine",
				]),
			),
		)
		.all();
	const out: number[] = [];
	for (const r of rows) {
		if (r.at == null) continue;
		const p = r.payload as Record<string, unknown>;
		let leg = r.kind === "runner_strength";
		if (r.kind === "tweak_exercise") {
			const ex = infos.get(String(p.exerciseId));
			const changes = (p.changes ?? {}) as { sets?: number };
			leg = changes.sets != null && ex?.group != null && legs.has(ex.group);
		}
		if (r.kind === "new_routine")
			leg = ((p.exercises ?? []) as { exerciseId: string }[]).some((e) => {
				const g = infos.get(e.exerciseId)?.group;
				return g != null && legs.has(g);
			});
		if (leg) out.push(weekOf(localDay(r.at, tz)));
	}
	return out;
}

/** Recent easy pace, min/km: the median of the last 30 days' runs with a distance. */
function recentPace(runs: readonly RunDto[], today: number): number | null {
	const xs = runs
		.filter((r) => r.day > today - 30 && r.distanceM && r.distanceM > 500)
		.map(
			(r) => (r.movingS ?? r.durationS) / 60 / ((r.distanceM as number) / 1000),
		)
		.filter((p) => p > 3 && p < 15)
		.sort((a, b) => a - b);
	return xs.length ? xs[Math.floor(xs.length / 2)] : null;
}

// --- lifting on the calendar --------------------------------------------------------------

function liftDays(
	programme: ProgrammeDto | null,
	weekdaysOn: readonly number[],
	week: number,
	today: number,
	tz: string,
): LiftDay[] {
	const done = db
		.select({
			id: sessions.id,
			title: sessions.title,
			at: sessions.startedAt,
			tz: sessions.tz,
			routineId: sessions.routineId,
			planItem: sessions.planItem,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				gte(sessions.startedAt, (week - 1) * DAY),
				lt(sessions.startedAt, (week + 8) * DAY),
			),
		)
		.all()
		.map((s) => ({ ...s, day: localDay(s.at, s.tz || tz) }))
		.filter((s) => s.day >= week && s.day < week + 7);
	const routineById = new Map(
		(programme?.sessions ?? []).map((r) => [r.id, r]),
	);
	const out: LiftDay[] = done.map((s) => {
		const r = s.routineId ? routineById.get(s.routineId) : undefined;
		return {
			day: s.day,
			id: s.id,
			name: s.title,
			heavyLower: r
				? isHeavyLower(r.exercises)
				: /squat|deadlift|lower|legs|knäböj|marklyft|underkropp|\bben\b/iu.test(
						s.title,
					),
			done: true,
		};
	});
	// An extra workout done on a day leaves that day's planned session to come.
	const doneDays = new Set(
		done.filter((s) => extraOf(s.planItem) == null).map((s) => s.day),
	);
	const next = (programme?.sessions ?? [])
		.filter((s) => !s.doneSessionId)
		.sort((a, b) => a.week - b.week || a.day - b.day);
	const open: number[] = [];
	for (let d = Math.max(week, today); d < week + 7; d++)
		if (weekdaysOn.includes(weekday(d)) && !doneDays.has(d)) open.push(d);
	// Next Monday too, so a long run on Sunday can see a heavy leg day coming.
	if (weekdaysOn.includes(0)) open.push(week + 7);
	open.forEach((day, i) => {
		const s = next[i];
		out.push({
			day,
			id: s?.id ?? `lift:${day}`,
			name: s?.name ?? "Lifting",
			heavyLower: s ? isHeavyLower(s.exercises) : false,
			done: false,
		});
	});
	// Extra workouts still to come are lifting too: the same rules apply to them.
	for (const x of programme?.extras ?? []) {
		const day = dayOf(x.date);
		if (x.doneSessionId || day < Math.max(week, today) || day >= week + 7)
			continue;
		const r = x.routineId ? routineById.get(x.routineId) : undefined;
		out.push({
			day,
			id: `extra:${x.id}`,
			name: x.name,
			heavyLower: r ? isHeavyLower(r.exercises) : false,
			done: false,
		});
	}
	return out;
}

/**
 * Pain flags from chat on the legs (knee, hip, ankle, whole body) gate running. Flags the run
 * gate raised itself are already part of the replay, so they don't count twice.
 */
function chatLegFlag(now: number): "red" | "amber" | null {
	const flags = db
		.select({ region: painFlags.region, level: painFlags.level })
		.from(painFlags)
		.where(
			mineAnd(
				painFlags,
				isNull(painFlags.clearedAt),
				gt(painFlags.expiresAt, now),
				ne(painFlags.rule, "run_gate"),
			),
		)
		.all()
		.filter((f) => LEG_REGIONS.has(f.region));
	return flags.some((f) => f.level === "red")
		? "red"
		: flags.length
			? "amber"
			: null;
}

/**
 * The Health & energy goal pauses running in its cautious modes (research 05 §5.3–5.4): the
 * light plan (no walk–run), pregnancy (no new walk–run start) and the first 12 weeks after a
 * birth (no running). Runs not done are blocked with the reason; her week swaps them for walks.
 */
export function healthRunHold(now = Date.now()): Reason | null {
	const p = goalOf().health;
	if (!p) return null;
	if (healthMode(p, now) === "blocked")
		return {
			code: "health_blocked",
			text: tr({
				en: "On hold until you've talked to a doctor.",
				sv: "Pausad tills du har pratat med en läkare.",
			}),
		};
	const notes = modeNotes(p, now);
	if (notes.includes("light"))
		return {
			code: "health_light",
			text: tr({
				en: "On hold in the light plan: walk instead until a doctor or health professional says exercise is okay.",
				sv: "Pausad i den lätta planen: promenera i stället tills en läkare eller annan vårdpersonal har sagt att träning är okej.",
			}),
		};
	if (notes.includes("pregnancy"))
		return {
			code: "health_pregnancy",
			text: tr({
				en: "On hold during pregnancy: walk instead, and ask your midwife before running.",
				sv: "Pausad under graviditeten: promenera i stället och fråga din barnmorska innan du springer.",
			}),
		};
	if (notes.includes("postpartum"))
		return {
			code: "health_postpartum",
			text: tr({
				en: "On hold until 12 weeks after the birth: walk instead.",
				sv: "Pausad tills 12 veckor efter förlossningen: promenera i stället.",
			}),
		};
	return null;
}

/** Blocks that take a run off the week: the pain gate and a sick day. */
const OFF_CODES = new Set(["red_rest", "pain_flag", "ill_rest"]);

/**
 * Blocked only by her Health & energy mode (light, pregnancy, early postpartum): the run keeps
 * its day and Today offers a walk of the same minutes. Any other block drops it.
 */
export const heldOnly = (r: Pick<PlannedRun, "status" | "reasons">) =>
	r.status === "blocked" && !r.reasons.some((x) => OFF_CODES.has(x.code));

const illRestReason = (): Reason => ({
	code: "ill_rest",
	text: tr({
		en: "Rest today: you checked in with a fever or an illness below the neck. Running waits until you feel better.",
		sv: "Vila i dag: du checkade in med feber eller sjukdom under halsen. Löpningen väntar tills du mår bättre.",
	}),
});

// --- the whole picture --------------------------------------------------------------------

type Computed = {
	plan: RunPlanDto;
	settings: PlanSettings;
	tz: string;
	today: number;
	week: number;
	runs: RunDto[];
	events: RunEvent[];
	state: RunState;
	planned: PlannedRun[];
	dropped: PlannedRun[];
	lifts: LiftDay[];
	schedule: ReturnType<typeof scheduleWeek>;
	weekly: ReturnType<typeof weekRuns>;
	painFlag: "red" | "amber" | null;
	pace: number | null;
	programme: ProgrammeDto | null;
	daily: DayAdjustment | null;
	unlocked: { strides: boolean; quality: boolean };
};

function compute(now = Date.now(), planOverride?: RunPlanDto): Computed | null {
	const plan = planOverride ?? activeRunPlan();
	if (!plan) return null;
	const tz = userTz();
	const today = localDay(now, tz);
	const week = weekOf(today);
	const settings = settingsOf(plan);
	const { runs, events } = eventsOf(allRuns(), plan.config.painBaseline);
	const state = replay({
		plan: settings,
		runs: events,
		today,
		legRaiseWeeks: legRaiseWeeks(tz),
	});
	const painFlag = chatLegFlag(now);
	const programme = activeProgramme(now);
	const pw = programme?.weeks.find((w) => w.week === programme.currentWeek);
	const liftDeload = pw?.phase === "deload" || Boolean(pw?.reactiveDeload);
	const checks = recentCheckins(now);
	const todays = checks.filter((c) => localDay(c.at, tz) === today).at(-1);
	const health = goalOf().health != null;
	// Her Health & energy check-in counts too (research 05 §6.4), the same way Today reads it:
	// a low day or a head cold makes the run easy and shorter; a fever or an illness below the
	// neck takes today's run off.
	const daily = health ? runDayAdjustment(today) : null;
	const illRest = daily?.level === "ill_rest";
	const readinessLow =
		(todays
			? readinessLevel(
					todays,
					checks.filter((c) => c.at < todays.at && c.at > todays.at - 28 * DAY),
				).level === "low"
			: false) ||
		daily?.level === "low" ||
		daily?.level === "ill_light";
	const pace = recentPace(runs, today);
	const overrides = Object.fromEntries(
		Object.entries(plan.config.overrides).filter(
			([k]) => Number(k.split(":")[0]) === week,
		),
	) as Record<string, Override>;
	const weekly = weekRuns({
		plan: settings,
		state,
		week,
		today,
		runs: events.map((e) => ({
			id: e.id,
			day: e.day,
			minutes: e.minutes,
			km: e.km,
		})),
		done: runs
			.filter(
				(r) => r.day >= week && r.day < week + 7 && r.day >= settings.startDay,
			)
			.map((r) => ({
				id: r.id,
				day: r.day,
				minutes: r.durationS / 60,
				km: r.distanceM == null ? null : r.distanceM / 1000,
			})),
		// Her "Walk only" handles that run: it isn't placed again, and isn't a run for the caps.
		walked: health ? healthWalkedRuns(week) : undefined,
		overrides,
		painFlag,
		held: healthRunHold(now),
		liftDeload,
		readinessLow,
		pace,
	});
	// Health & energy: her strength sessions where her week has them (her moves included), so a
	// clash with a session she moved is solved by placing the run, not by moving her session.
	const lifts =
		(health ? healthLiftDays(week) : null) ??
		liftDays(
			programme,
			// The programme's lifting days (his moves included), the same days Today shows.
			liftWeekdaysFor(week) ??
				(plan.config.liftWeekdays.length
					? plan.config.liftWeekdays
					: defaultLiftDays(programme)),
			week,
			today,
			tz,
		);
	const unlocked = {
		strides:
			state.phase === "continuous" &&
			state.buildWeeks >= STRIDES_AFTER_WEEKS &&
			greenFor(state, today, 21),
		quality:
			state.phase === "continuous" &&
			state.buildWeeks >= QUALITY_AFTER_WEEKS &&
			greenFor(state, today, 21) &&
			plan.goal !== "run30" &&
			plan.goal !== "5k",
	};
	const cal: CalRun[] = weekly.runs.map((r) => ({
		key: r.key,
		type: r.type,
		minutes: r.minutes,
		day: r.day,
		done: r.status === "done",
		// A run held only by her Health & energy mode keeps a day: Today shows it as a walk of
		// the same minutes on that day. Pain-gate blocks take the run off the week.
		blocked: r.status === "blocked" && !heldOnly(r),
	}));
	const schedule = scheduleWeek({
		week,
		today,
		lifts,
		runs: cal,
		preferred: plan.config.runWeekdays,
		consecutiveOk: unlocked.quality,
		from: state.blockedUntil != null ? state.blockedUntil + 1 : undefined,
	});
	const dayOfKey = new Map(schedule.runs.map((r) => [r.key, r.day]));
	const dropped = new Set(schedule.dropped);
	const placed = weekly.runs.map((r): PlannedRun => {
		const day = dayOfKey.get(r.key) ?? r.day;
		// A sick day blocks today's run with the reason; from tomorrow it is placed again.
		return illRest && day === today && r.status === "planned"
			? {
					...r,
					day,
					status: "blocked",
					reasons: [...r.reasons, illRestReason()],
				}
			: { ...r, day };
	});
	return {
		plan,
		settings,
		tz,
		today,
		week,
		runs,
		events,
		state,
		planned: placed.filter((r) => !dropped.has(r.key)),
		dropped: placed.filter((r) => dropped.has(r.key)),
		lifts: lifts.filter((l) => l.day < week + 7),
		schedule,
		weekly,
		painFlag,
		pace,
		programme,
		unlocked,
		daily,
	};
}

/**
 * This week's runs for the Health & energy queue: the placed runs (with the scheduler's day,
 * every cap and the pain gate applied), the ones the scheduler couldn't place, and the placed
 * runs' minutes. Null without a run plan.
 */
export function runWeekForHealth(now = Date.now()): {
	week: number;
	runs: (PlannedRun & { dropped: boolean })[];
	minutes: number;
} | null {
	const c = compute(now);
	if (!c) return null;
	return {
		week: c.week,
		runs: [
			...c.planned.map((r) => ({ ...r, dropped: false })),
			...c.dropped.map((r) => ({ ...r, dropped: true })),
		].sort((a, b) => a.index - b.index),
		// Runs the scheduler couldn't place this week don't take a walk's place.
		minutes: c.planned.reduce((n, r) => n + r.minutes, 0),
	};
}

function hrMaxOf(c: Computed): {
	hrMax: number | null;
	source: RunningDto["hrMaxSource"];
} {
	if (c.plan.config.hrMax)
		return { hrMax: c.plan.config.hrMax, source: "setting" };
	const seen = Math.max(0, ...c.runs.map((r) => r.maxHr ?? 0));
	return seen >= 150
		? { hrMax: seen, source: "observed" }
		: { hrMax: null, source: null };
}

/** Easy running: 60–77 % of max heart rate (02 §3.3 zone 1–2, design choice for the target). */
export const easyHrOf = (hrMax: number | null): [number, number] | null =>
	hrMax ? [Math.round(hrMax * 0.6), Math.round(hrMax * 0.77)] : null;

function checkinsDue(c: Computed): CheckinDue[] {
	const out: CheckinDue[] = [];
	for (const r of c.runs.slice(-5)) {
		const title = r.title || tr({ en: "the run", sv: "löpturen" });
		const has = (k: string) => r.checkins.some((x) => x.kind === k);
		if (!has("after_run") && c.today - r.day <= 2)
			out.push({ runId: r.id, kind: "after_run", day: r.day, title });
		if (!has("next_morning") && c.today > r.day && c.today - r.day <= 2)
			out.push({ runId: r.id, kind: "next_morning", day: r.day, title });
	}
	return out;
}

function loadWeeks(c: Computed): RunningDto["load"] {
	const out: RunningDto["load"] = [];
	const infos = exerciseInfos();
	for (let i = 5; i >= 0; i--) {
		const start = c.week - i * 7;
		const rs = c.runs.filter((r) => r.day >= start && r.day < start + 7);
		const load = volumeLoad(
			startOfDay(start, c.tz),
			startOfDay(start + 7, c.tz),
			infos,
		);
		const sum = (groups: readonly (keyof typeof load)[]) =>
			groups.reduce((n, g) => n + (load[g] ?? 0), 0);
		const legs = sum(["quads", "hamstrings", "glutes", "calves"]);
		const all = sum(Object.keys(load) as (keyof typeof load)[]);
		out.push({
			start,
			runMinutes: Math.round(rs.reduce((n, r) => n + r.durationS / 60, 0)),
			runKm:
				Math.round(rs.reduce((n, r) => n + (r.distanceM ?? 0) / 1000, 0) * 10) /
				10,
			legSets: Math.round(legs * 10) / 10,
			sets: Math.round(all * 10) / 10,
		});
	}
	return out;
}

function strengthOf(c: Computed): RunningDto["strength"] {
	const p = c.programme;
	if (!p || p.currentWeek == null) return null;
	const ids = p.sessions
		.filter((s) => s.week === p.currentWeek)
		.flatMap((s) => s.exercises.map((e) => e.exerciseId));
	const open = db
		.select({ id: coachDrafts.id })
		.from(coachDrafts)
		.where(
			mineAnd(
				coachDrafts,
				eq(coachDrafts.kind, "runner_strength"),
				eq(coachDrafts.status, "pending"),
			),
		)
		.orderBy(desc(coachDrafts.createdAt))
		.get();
	const cov = coverage(ids);
	return {
		coverage: cov,
		missing: Object.values(cov).filter((v) => !v).length,
		draftId: open?.id ?? null,
	};
}

export type HardClash = { sig: string; text: string };

/** This week's hard clashes between lifting and running. Empty without a run plan. */
export function hardClashes(now = Date.now()): HardClash[] {
	const c = compute(now);
	if (!c) return [];
	return c.schedule.collisions
		.filter((x) => x.severity === "hard")
		.map((x) => ({ sig: `${x.code}:${x.day}:${x.runKey}`, text: x.text }));
}

export function runningState(now = Date.now()): RunningDto {
	const tz = userTz();
	const today = localDay(now, tz);
	const c = compute(now);
	const garmin = garminStatus();
	if (!c) {
		const runs = allRuns();
		return {
			plan: null,
			tz,
			today,
			phase: "walk_run",
			step: 0,
			steps: WALK_RUN.length,
			ladder: WALK_RUN,
			stepGreen: 0,
			level: "walk_run",
			weeklyMinutes: 0,
			buildWeeks: 0,
			stepBack: false,
			timeline: null,
			week: null,
			todayRun: null,
			dayAdjust: null,
			nextRun: null,
			gate: {
				state: null,
				provisional: false,
				blockedUntil: null,
				physio: false,
				painFlag: null,
				cadenceCue: false,
			},
			checkinsDue: [],
			recent: runs.slice(-10).reverse(),
			load: [],
			log: [],
			strength: null,
			easyHr: null,
			hrMaxSource: null,
			pace: null,
			garmin: {
				connected: garmin.configured,
				attribution: runs.some((r) => r.source === "garmin_api"),
			},
		};
	}
	const { state } = c;
	const last = [...c.runs].reverse().find((r) => r.gate);
	const open = c.planned.filter((r) => r.status !== "done");
	const todayRun = open.find((r) => r.day === c.today) ?? null;
	const nextRun =
		open
			.filter((r) => r.day != null && r.day >= c.today)
			.sort((a, b) => (a.day ?? 0) - (b.day ?? 0))[0] ?? null;
	const hr = hrMaxOf(c);
	const gateState: Gate | null =
		c.painFlag === "red" ||
		(state.blockedUntil != null && c.today <= state.blockedUntil)
			? "red"
			: state.lastGate?.gate === "amber" && state.runsSinceGate === 0
				? "amber"
				: c.painFlag === "amber"
					? "amber"
					: (state.lastGate?.gate ?? null);
	return {
		plan: c.plan,
		tz: c.tz,
		today: c.today,
		phase: state.phase,
		step: state.step,
		steps: WALK_RUN.length,
		ladder: WALK_RUN,
		stepGreen: state.stepGreen,
		level: levelOf(state),
		weeklyMinutes: c.weekly.target.total,
		buildWeeks: state.buildWeeks,
		stepBack: isStepBackWeek(state),
		timeline: timeline(c.settings, state, c.today),
		week: {
			start: c.week,
			days: c.schedule.days.map((d) => ({
				day: d.day,
				items: d.items,
			})),
			collisions: c.schedule.collisions,
			consecutiveOk: c.unlocked.quality,
			runs: c.planned,
			dropped: c.dropped,
			total: c.weekly.target.total,
		},
		todayRun,
		dayAdjust: c.daily,
		nextRun,
		gate: {
			state: gateState,
			provisional: Boolean(last?.gate?.provisional),
			blockedUntil:
				state.blockedUntil != null && c.today <= state.blockedUntil
					? state.blockedUntil
					: null,
			physio: c.weekly.physio,
			painFlag: c.painFlag,
			cadenceCue: c.planned.some((r) => r.cadenceCue),
		},
		checkinsDue: checkinsDue(c),
		recent: c.runs.slice(-10).reverse(),
		load: loadWeeks(c),
		log: state.log.slice(-12).reverse(),
		strength: strengthOf(c),
		easyHr: easyHrOf(hr.hrMax),
		hrMaxSource: hr.source,
		pace: c.pace,
		garmin: {
			connected: garmin.configured,
			attribution: c.runs.some((r) => r.source === "garmin_api"),
		},
	};
}

/** Runs, newest first, with their pain gate; `before` pages by start time. */
export function runsWithGate(before: number | null, limit = 30): RunDto[] {
	const plan = activeRunPlan();
	const { runs } = eventsOf(allRuns(), plan?.config.painBaseline ?? 0);
	return runs
		.filter((r) => before == null || r.startedAt < before)
		.reverse()
		.slice(0, limit);
}

/** Running facts for the weekly review of the week starting `weekStart` (YYYY-MM-DD). */
export function runReview(
	weekStart: string,
	now = Date.now(),
): ReviewRunning | null {
	const plan = activeRunPlan();
	const start = dayOf(weekStart);
	const { runs } = eventsOf(allRuns(), plan?.config.painBaseline ?? 0);
	const week = runs.filter((r) => r.day >= start && r.day < start + 7);
	if (!plan && week.length === 0) return null;
	const s = plan ? runningState(now) : null;
	// A finished week's planned runs are the ones it had on its last day.
	const last = startOfDay(start + 7, userTz()) - 1;
	// A plan that was made or starts after the week planned nothing in it.
	const row = activeRow();
	const existed =
		row != null && row.createdAt <= last && dayOf(row.startDate) < start + 7;
	const planned = !existed
		? null
		: now > last
			? runningState(last).week
			: s?.week;
	// Runs that no longer fit are missed; runs the plan held back for pain never were planned.
	const runsPlanned =
		planned?.start === start
			? [...planned.runs, ...planned.dropped].filter(
					(r) => r.status !== "blocked",
				).length
			: null;
	const count = (g: Gate) => week.filter((r) => r.gate?.gate === g).length;
	const level = !s
		? null
		: s.phase === "walk_run"
			? tr({
					en: `walk-run step ${s.step + 1} of ${s.steps}`,
					sv: `gå-spring steg ${s.step + 1} av ${s.steps}`,
				})
			: tr({
					en: `${s.weeklyMinutes} min of running a week`,
					sv: `${s.weeklyMinutes} min löpning i veckan`,
				});
	return {
		level,
		runsDone: week.length,
		runsPlanned,
		minutes: Math.round(week.reduce((n, r) => n + r.durationS / 60, 0)),
		km:
			Math.round(week.reduce((n, r) => n + (r.distanceM ?? 0) / 1000, 0) * 10) /
			10,
		gates: {
			green: count("green"),
			amber: count("amber"),
			red: count("red"),
			unchecked: week.filter((r) => !r.gate).length,
		},
		gate: s?.gate.state ?? null,
		restUntil: s?.gate.blockedUntil == null ? null : isoOf(s.gate.blockedUntil),
		physio: s?.gate.physio ?? false,
	};
}

/** A run with its gate and the cap check against the 30 days before it. */
export function runDetailWithGate(id: string): RunDetailDto {
	const d = runDetail(id);
	const plan = activeRunPlan();
	const { runs } = eventsOf(allRuns(), plan?.config.painBaseline ?? 0);
	const mine = runs.find((r) => r.id === id);
	const earlier = runs
		.filter((r) => r.startedAt < d.startedAt)
		.map((r) => ({
			day: r.day,
			minutes: r.durationS / 60,
			km: r.distanceM == null ? null : r.distanceM / 1000,
		}));
	return {
		...d,
		gate: mine?.gate ?? null,
		spike: spikeOf(
			{
				day: d.day,
				minutes: d.durationS / 60,
				km: d.distanceM == null ? null : d.distanceM / 1000,
			},
			earlier,
		),
	};
}

/** After a check-in: recompute the run's gate and mirror it into the lifting pain flags. */
export function afterCheckin(runId: string): RunDto["gate"] {
	const plan = activeRunPlan();
	const { runs, events } = eventsOf(allRuns(), plan?.config.painBaseline ?? 0);
	const r = runs.find((x) => x.id === runId);
	const e = events.find((x) => x.id === runId);
	syncGateFlag(
		runId,
		(r?.gate?.gate ?? null) as Gate | null,
		(e?.area ?? null) as PainArea | null,
	);
	return r?.gate ?? null;
}

// --- drafts and moves ---------------------------------------------------------------------

/** What the run-draft validator needs (engine/run/validate-run.ts); null without a plan. */
export function runCtx(now = Date.now()): RunCtx | null {
	const c = compute(now);
	if (!c) return null;
	const { state } = c;
	const gate: RunCtx["gate"] =
		c.painFlag === "red" ||
		(state.blockedUntil != null && c.today <= state.blockedUntil)
			? "red"
			: c.painFlag === "amber" ||
					(state.lastGate?.gate === "amber" && state.runsSinceGate === 0)
				? "amber"
				: "green";
	const target = weekTarget(state, c.settings, c.week);
	return {
		goal: c.plan.goal,
		raceDay: c.settings.raceDay,
		week: c.week,
		today: c.today,
		runs: c.planned,
		lifts: c.lifts,
		consecutiveOk: c.unlocked.quality,
		unlocked: c.unlocked,
		gate,
		history: c.events.map((e) => ({
			day: e.day,
			minutes: e.minutes,
			km: e.km,
		})),
		pace: c.pace,
		plannedMinutes: (t: RunType) => specFor(t, target, state).minutes,
		timeline: (goal, raceDay) =>
			timeline({ ...c.settings, goal, raceDay }, state, c.today),
		dayOf: (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? dayOf(iso) : Number.NaN),
	};
}

/** Apply a validated running draft to the stored plan (called inside the draft transaction). */
export function applyRunDraft(payload: RunDraftPayload): void {
	const p = activeRunPlan();
	if (!p) throw new HttpError(409, "no run plan");
	if (payload.kind === "run_goal") {
		saveConfig(p.id, p.config, {
			goal: payload.goal,
			raceDate: payload.raceDate === undefined ? p.raceDate : payload.raceDate,
		});
		return;
	}
	const ov = { ...(p.config.overrides[payload.key] ?? {}) };
	if (payload.kind === "move_run") ov.day = dayOf(payload.toDate);
	else {
		ov.type = payload.type;
		if (payload.minutes != null) ov.minutes = payload.minutes;
	}
	saveConfig(p.id, {
		...p.config,
		overrides: pruneOverrides({ ...p.config.overrides, [payload.key]: ov }),
	});
}

/** Overrides only matter for the current and coming weeks; drop old ones. */
function pruneOverrides(
	o: RunPlanConfig["overrides"],
): RunPlanConfig["overrides"] {
	const week = weekOf(localDay(Date.now(), userTz()));

	return Object.fromEntries(
		Object.entries(o).filter(([k]) => Number(k.split(":")[0]) >= week),
	);
}

export const moveInput = z.object({
	date: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.nullable(),
});

/**
 * The owner moves a run on the calendar. Their call: it's saved and the response lists any rule
 * it breaks (the coach can't do this; its moves are drafts the engine blocks).
 */
export function moveRun(key: string, date: string | null): RunningDto {
	const p = activeRunPlan();
	if (!p) throw new HttpError(409, "no run plan");
	const c = compute();
	if (!c) throw new HttpError(409, "no run plan");
	const run =
		c.planned.find((r) => r.key === key) ??
		c.dropped.find((r) => r.key === key);
	if (!run || run.status === "done")
		throw new HttpError(404, "no such planned run");
	const ov = { ...(p.config.overrides[key] ?? {}) };
	if (date == null) delete ov.day;
	else {
		const day = dayOf(date);
		if (day < c.week || day >= c.week + 7 || day < c.today)
			throw new HttpError(400, "Runs move within the rest of this week.");
		if (c.planned.some((r) => r.key !== key && r.day === day))
			throw new HttpError(
				400,
				"There's already a run that day. A missed run is skipped, never doubled up.",
			);
		ov.day = day;
	}
	saveConfig(p.id, {
		...p.config,
		overrides: pruneOverrides({ ...p.config.overrides, [key]: ov }),
	});
	return runningState();
}

/** The planned run a workout file is built from (current week only). */
export function plannedRun(key: string): {
	run: PlannedRun;
	easyHr: [number, number] | null;
} {
	const c = compute();
	if (!c) throw new HttpError(404, "no run plan");
	const run = c.planned.find((r) => r.key === key);
	if (run?.status !== "planned")
		throw new HttpError(404, "no such planned run");
	return { run, easyHr: easyHrOf(hrMaxOf(c).hrMax) };
}
