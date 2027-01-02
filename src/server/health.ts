// The Health & energy goal on the server (research 05): the profile from onboarding, the daily
// check-in, logged activities and the week. The week's targets and queue are stored on its first
// day; what's done, the reshuffle, Next up and the sessions are worked out on every read from
// what she logged, so an edit or a delete simply changes the answer.
import {
	and,
	asc,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
} from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	activities,
	dailyCheckins,
	exerciseMuscles,
	exercises,
	planWeeks,
	runs,
	sessionExercises,
	sessions,
	setLogs,
	userProfiles,
	userSettings,
} from "#/db/schema/index.ts";
import { rirOf } from "#/engine/e1rm.ts";
import {
	adjustToday,
	type DailyCheckin,
	energyPattern,
	wellness,
} from "#/engine/health/checkin.ts";
import {
	filterOf,
	gymStart,
	isGluteExercise,
	isLower,
	LADDERS,
	type LadderFilter,
	ladderFor,
	PATTERN_REGIONS,
	PATTERNS,
	type Pattern,
	passedTest,
	startOn,
} from "#/engine/health/ladders.ts";
import {
	AGE_BANDS,
	activityTier,
	balanceTarget,
	CAN_DO,
	conservativeMode,
	EFFORTS,
	EQUIPMENT,
	type EquipLevel,
	effortOf,
	FOCUSES,
	HEALTH,
	type HealthMode,
	type HealthProfile,
	healthMode,
	isPregnant,
	JOINT_REGIONS,
	levelForDay,
	MINUTE_BUCKETS,
	MODALITIES,
	packScreen,
	runPathAllowed,
	SCREEN_QUESTIONS,
	type Weekday,
} from "#/engine/health/profile.ts";
import {
	type Bump,
	type Exposure,
	type Felt,
	type LoadKind,
	type PatternState,
	type ProgressCtx,
	replay,
	startRank,
	swapTo,
	swapTop,
} from "#/engine/health/progression.ts";
import {
	mobilitySession,
	type SessionPlan,
	strengthSession,
} from "#/engine/health/session.ts";
import {
	ACTIVITY_KINDS,
	type ActivityKind,
	DEFAULT_INTENSITY,
	type Intensity,
	modalities,
	movementMinutes,
	nextUp,
	type PlanInput,
	planWeek,
	type QueueItem,
	refitWalks,
	reshuffle,
	runItemId,
	sortQueue,
	type WeekHistory,
} from "#/engine/health/week.ts";
import { dayOf, isoOf, localDay, weekday, weekOf } from "#/engine/run/days.ts";
import type {
	ActivityDto,
	HealthDto,
	HealthQueueItem,
} from "#/lib/api-types.ts";
import { mine, mineAnd, owned, uid } from "./context.ts";
import { checkinsSince, runDayAdjustment } from "./daily-checkin.ts";
import { activePainFlags } from "./engine.ts";
import { goalOf, replanHealthWeek } from "./goal.ts";
import { HttpError } from "./http.ts";
import { healthReminders } from "./reminders.ts";
import { healthRunHold, heldOnly, runWeekForHealth } from "./run/plan.ts";
import { getUiPrefs } from "./settings.ts";

// --- profile ---

const weekdayZ = z.number().int().min(0).max(6);
/** A real calendar date, YYYY-MM-DD (no 2026-13-01 or 2026-02-30). */
const date = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine((s) => {
		const t = Date.parse(`${s}T00:00:00Z`);
		return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
	}, "not a calendar date");

/** Onboarding answers (§5); every health question is optional and stored as flags. */
export const healthProfileInput = z.object({
	ageBand: z.enum(AGE_BANDS).nullable(),
	activity: z.object({
		days: z.number().int().min(0).max(7),
		minutes: z.number().int().min(0).max(600),
		strengthDays: z.union([z.literal(0), z.literal(1), z.literal(2)]),
		walk30: z.enum(["yes", "unsure", "no"]),
	}),
	equipment: z.object({
		items: z.array(z.enum(EQUIPMENT)).max(EQUIPMENT.length),
		bands: z.array(z.string().trim().min(1).max(24)).max(8),
		dumbbellsKg: z.array(z.number().min(0.5).max(100)).max(30),
		kettlebellsKg: z.array(z.number().min(1).max(100)).max(10),
		gym: z.enum(["never", "occasionally", "regularly"]),
	}),
	days: z.array(weekdayZ).min(1).max(7),
	minutes: z.union(
		MINUTE_BUCKETS.map((m) => z.literal(m)) as [
			z.ZodLiteral<20>,
			z.ZodLiteral<30>,
			z.ZodLiteral<45>,
			z.ZodLiteral<60>,
		],
	),
	gymDays: z.array(weekdayZ).max(7),
	canDo: z.array(z.enum(CAN_DO)).max(CAN_DO.length).optional(),
	focus: z.enum(FOCUSES).optional(),
	tenMinute: z.boolean(),
	prefs: z.object({
		likes: z.array(z.enum(MODALITIES)).max(MODALITIES.length),
		dislikes: z.array(z.enum(MODALITIES)).max(MODALITIES.length),
		floorOk: z.boolean(),
		jumpOk: z.boolean(),
		outdoor: z.enum(["outdoor", "indoor", "both"]),
	}),
	runPath: z.boolean(),
	screen: z.object({
		// Unanswered questions are null (or missing); a yes counts either way.
		answers: z
			.object(
				Object.fromEntries(
					SCREEN_QUESTIONS.map((q) => [q, z.boolean().nullish()]),
				) as Record<
					(typeof SCREEN_QUESTIONS)[number],
					z.ZodOptional<z.ZodNullable<z.ZodBoolean>>
				>,
			)
			.nullable(),
		cleared: z.enum(["yes", "no", "unsure"]).nullable(),
		assessed: z.boolean(),
		regions: z.array(z.enum(JOINT_REGIONS)).max(JOINT_REGIONS.length),
	}),
	pregnancy: z.object({
		status: z.enum(["none", "pregnant", "postpartum", "undisclosed"]),
		since: date.nullable(),
		due: date.nullable(),
	}),
	checkinMode: z.enum(["daily", "before", "off"]),
	cues: z
		.array(
			z.object({
				label: z.enum(["A", "B"]),
				day: weekdayZ.nullable(),
				time: z.string().max(5),
				place: z.string().trim().max(60),
			}),
		)
		.max(2),
	detailed: z.boolean(),
	tz: z.string().min(1).max(64),
});

export const goalInput = z.discriminatedUnion("goal", [
	z.object({ goal: z.literal("strength") }),
	z.object({
		goal: z.literal("health"),
		health: healthProfileInput,
		/**
		 * Onboarding steps she went through on this save: a reviewed screen restarts the
		 * 12-month re-screen clock (and the light-plan reminder), a reviewed pregnancy answer
		 * the four-week one.
		 */
		reviewed: z
			.array(z.enum(["screen", "pregnancy"]))
			.max(2)
			.optional(),
	}),
]);

const validTz = (tz: string) => {
	try {
		new Intl.DateTimeFormat("en", { timeZone: tz });
		return tz;
	} catch {
		return "UTC";
	}
};

export { goalOf } from "./goal.ts";

/** Save the goal and onboarding answers. A change mid-week re-plans this week. */
export function saveGoal(input: z.infer<typeof goalInput>, now = Date.now()) {
	const before = goalOf().health;
	let health: HealthProfile | null = null;
	if (input.goal === "health") {
		const p = input.health;
		const screen = packScreen(p.screen.answers ?? {}, p.screen);
		health = {
			...p,
			days: [...new Set(p.days)].sort() as Weekday[],
			gymDays: [...new Set(p.gymDays)].sort() as Weekday[],
			// A form from before these questions doesn't send them: what she answered stays.
			canDo: p.canDo ?? before?.canDo,
			focus: p.focus ?? before?.focus,
			prefs: {
				...p.prefs,
				dislikes: p.prefs.dislikes,
				likes: p.prefs.likes.filter((m) => !p.prefs.dislikes.includes(m)),
				jumpOk: p.prefs.jumpOk && !isPregnant(p),
			},
			screen: {
				...p.screen,
				...screen,
				at:
					before &&
					!input.reviewed?.includes("screen") &&
					JSON.stringify(before.screen.answers) ===
						JSON.stringify(screen.answers)
						? before.screen.at
						: now,
			},
			// For a pregnancy, `since` is the date of her latest answer (§5.4 status expiry).
			pregnancy:
				p.pregnancy.status === "pregnant"
					? {
							...p.pregnancy,
							since:
								before?.pregnancy.status === "pregnant" &&
								before.pregnancy.since &&
								!input.reviewed?.includes("pregnancy")
									? before.pregnancy.since
									: isoOf(localDay(now, validTz(p.tz))),
						}
					: p.pregnancy,
			tz: validTz(p.tz),
			onboardedAt: before?.onboardedAt ?? now,
		} as HealthProfile;
		// A new 5K opt-in needs the offer to be allowed (§3.3). One she already made stays
		// through light, pregnancy or early-postpartum mode (the runs are held, not dropped),
		// unless she now dislikes running.
		if (
			health.runPath &&
			!runPathAllowed(health, now) &&
			!(before?.runPath && !health.prefs.dislikes.includes("running"))
		)
			health.runPath = false;
	}
	db.insert(userProfiles)
		.values({ userId: uid(), goal: input.goal, health })
		.onConflictDoUpdate({
			target: userProfiles.userId,
			set: { goal: input.goal, health, updatedAt: now },
		})
		.run();
	replanHealthWeek(now);
	return goalOf();
}

// --- check-ins ---

/** Check-ins and activities are logged for her today, or a day either side of it. */
export function nearToday(day: string, now = Date.now()) {
	const tz = goalOf().health?.tz ?? "UTC";
	if (Math.abs(dayOf(day) - localDay(now, tz)) > 1)
		throw new HttpError(400, "date must be within a day of today");
}

export const dailyCheckinInput = z.object({
	date,
	energy: z.number().int().min(1).max(5),
	mood: z.number().int().min(1).max(5),
	sleep: z.number().int().min(1).max(5),
	ill: z.enum(["none", "above_neck", "below_neck_or_fever"]),
});

export function saveDailyCheckin(
	c: z.infer<typeof dailyCheckinInput>,
): DailyCheckin {
	const now = Date.now();
	db.insert(dailyCheckins)
		.values({ ...c, userId: uid(), id: crypto.randomUUID() })
		.onConflictDoUpdate({
			target: [dailyCheckins.userId, dailyCheckins.date],
			set: { ...c, updatedAt: now },
		})
		.run();
	return c;
}

// --- activities ---

export const activityInput = z.object({
	kind: z.enum(ACTIVITY_KINDS),
	date,
	minutes: z.number().int().min(1).max(600),
	intensity: z.enum(["easy", "moderate", "vigorous"]).optional(),
	planItem: z.string().max(40).nullable().optional(),
});

export function logActivity(a: z.infer<typeof activityInput>): ActivityDto {
	const row = db
		.insert(activities)
		.values({
			userId: uid(),
			id: crypto.randomUUID(),
			kind: a.kind,
			date: a.date,
			startedAt: Date.parse(`${a.date}T12:00:00Z`),
			minutes: a.minutes,
			intensity: a.intensity ?? DEFAULT_INTENSITY[a.kind],
			planItem: a.planItem ?? null,
		})
		.returning()
		.get();
	return toActivity(row);
}

export function deleteActivity(id: string) {
	const r = db
		.delete(activities)
		.where(owned(activities, id))
		.returning()
		.get();
	if (!r) throw new HttpError(404, "not found");
	return { ok: true };
}

const toActivity = (r: typeof activities.$inferSelect): ActivityDto => ({
	id: r.id,
	kind: r.kind as ActivityKind,
	date: r.date,
	startedAt: r.startedAt,
	minutes: r.minutes,
	intensity: r.intensity as Intensity,
	planItem: r.planItem,
});

// --- the week ---

type Week = {
	weekStart: string;
	activities: ActivityDto[];
	/** Queue item ids done this week. */
	done: Set<string>;
	movementMin: number;
	strength: number;
	mobility: number;
	movedDays: Set<string>;
	/** Strength done on each local day. */
	strengthDays: Set<string>;
};

/** What she did in a week: movement minutes, strength sessions, mobility, done queue items. */
function weekDone(weekStart: string, tz: string): Week {
	const start = dayOf(weekStart);
	const end = isoOf(start + 7);
	const from = Date.parse(`${weekStart}T00:00:00Z`) - 86_400_000;
	const to = Date.parse(`${end}T00:00:00Z`) + 86_400_000;
	const inWeek = (ms: number, z: string) => {
		const d = localDay(ms, z || tz);
		return d >= start && d < start + 7 ? isoOf(d) : null;
	};
	const acts = db
		.select()
		.from(activities)
		.where(
			mineAnd(
				activities,
				gte(activities.date, weekStart),
				lt(activities.date, end),
			),
		)
		.orderBy(asc(activities.startedAt))
		.all()
		.map(toActivity);
	const w: Week = {
		weekStart,
		activities: acts,
		done: new Set(),
		movementMin: 0,
		strength: 0,
		mobility: 0,
		movedDays: new Set(),
		strengthDays: new Set(),
	};
	for (const a of acts) {
		w.movementMin += movementMinutes(a.minutes, a.intensity);
		w.movedDays.add(a.date);
		if (a.planItem?.startsWith(`${weekStart}:`))
			w.done.add(a.planItem.slice(weekStart.length + 1));
	}
	for (const r of db
		.select({ at: runs.startedAt, tz: runs.tz, s: runs.durationS })
		.from(runs)
		.where(
			mineAnd(
				runs,
				isNull(runs.deletedAt),
				gte(runs.startedAt, from),
				lt(runs.startedAt, to),
			),
		)
		.all()) {
		const d = inWeek(r.at, r.tz);
		if (!d) continue;
		w.movementMin += Math.round(r.s / 60);
		w.movedDays.add(d);
	}
	const ss = db
		.select({
			id: sessions.id,
			at: sessions.startedAt,
			tz: sessions.tz,
			planItem: sessions.planItem,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				gte(sessions.startedAt, from),
				lt(sessions.startedAt, to),
			),
		)
		.all();
	const counts = new Map<string, number>();
	if (ss.length)
		for (const r of db
			.select({
				sessionId: setLogs.sessionId,
				entry: setLogs.sessionExerciseId,
			})
			.from(setLogs)
			.where(
				mineAnd(
					setLogs,
					inArray(
						setLogs.sessionId,
						ss.map((s) => s.id),
					),
					isNull(setLogs.deletedAt),
					isNotNull(setLogs.completedAt),
					ne(setLogs.setType, "warmup"),
				),
			)
			.groupBy(setLogs.sessionId, setLogs.sessionExerciseId)
			.all())
			counts.set(r.sessionId, (counts.get(r.sessionId) ?? 0) + 1);
	for (const s of ss) {
		const d = inWeek(s.at, s.tz);
		if (!d) continue;
		const item = s.planItem?.startsWith(`${weekStart}:`)
			? s.planItem.slice(weekStart.length + 1)
			: null;
		const n = counts.get(s.id) ?? 0;
		if (n === 0 && !item) continue;
		if (item) w.done.add(item);
		w.movedDays.add(d);
		if (item?.startsWith("M")) w.mobility += 1;
		// A strength day needs a session covering four patterns (§3.2) or a planned one.
		else if (item?.startsWith("S-") || n >= 4) {
			w.strength += 1;
			w.strengthDays.add(d);
		}
	}
	return w;
}

const LEG_MUSCLES = ["quadriceps", "hamstrings", "glutes"];

/**
 * Today and yesterday, where she did a heavy leg session: two or more leg exercises with weight,
 * on a gym day of the plan or in a workout of her own with four exercises or more.
 */
function heavyLegDays(today: number, tz: string): Set<number> {
	const rows = db
		.select({
			session: sessions.id,
			at: sessions.startedAt,
			tz: sessions.tz,
			entry: sessionExercises.id,
			slot: sessionExercises.slot,
			kg: setLogs.weightKg,
			muscle: exerciseMuscles.muscle,
		})
		.from(sessions)
		.innerJoin(sessionExercises, eq(sessionExercises.sessionId, sessions.id))
		.innerJoin(setLogs, eq(setLogs.sessionExerciseId, sessionExercises.id))
		.leftJoin(
			exerciseMuscles,
			and(
				eq(exerciseMuscles.exerciseId, sessionExercises.exerciseId),
				eq(exerciseMuscles.role, "primary"),
				inArray(exerciseMuscles.muscle, LEG_MUSCLES),
			),
		)
		.where(
			and(
				mine(sessions),
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				isNull(sessionExercises.deletedAt),
				isNull(setLogs.deletedAt),
				isNotNull(setLogs.completedAt),
				ne(setLogs.setType, "warmup"),
				gte(sessions.startedAt, (today - 2) * 86_400_000),
			),
		)
		.all();
	const done = new Map<
		string,
		{ day: number; all: Set<string>; legs: Set<string>; gym: boolean }
	>();
	for (const r of rows) {
		const day = localDay(r.at, r.tz || tz);
		if (day !== today && day !== today - 1) continue;
		const s = done.get(r.session) ?? {
			day,
			all: new Set(),
			legs: new Set(),
			gym: false,
		};
		// A home session of the plan is not the heavy one.
		const gym = r.slot?.endsWith("@gym") === true;
		s.gym ||= gym;
		s.all.add(r.entry);
		if ((gym || !r.slot) && (r.kg ?? 0) > 0 && r.muscle != null)
			s.legs.add(r.entry);
		done.set(r.session, s);
	}
	return new Set(
		[...done.values()]
			.filter((s) => s.legs.size >= 2 && (s.gym || s.all.size >= 4))
			.map((s) => s.day),
	);
}

function historyOf(weekStart: string, tz: string): WeekHistory | null {
	const row = db
		.select()
		.from(planWeeks)
		.where(mineAnd(planWeeks, eq(planWeeks.weekStart, weekStart)))
		.get();
	if (!row) return null;
	const w = weekDone(weekStart, tz);
	// What she added on top of her week is extra: it never lowers (or pads) her completion.
	const queue = row.queue.filter((q) => !q.extra);
	const planned = queue.length;
	const doneN = queue.filter((q) => w.done.has(q.id)).length;
	return {
		targets: row.targets,
		movementMin: w.movementMin,
		completion: planned ? Math.min(1, doneN / planned) : 1,
	};
}

/** Days since she last logged anything (null: nothing yet). */
function daysOff(today: number, tz: string): number | null {
	const last = [
		db
			.select({ at: sessions.startedAt })
			.from(sessions)
			.where(
				mineAnd(
					sessions,
					isNull(sessions.deletedAt),
					isNotNull(sessions.endedAt),
				),
			)
			.orderBy(desc(sessions.startedAt))
			.limit(1)
			.get()?.at,
		db
			.select({ at: activities.startedAt })
			.from(activities)
			.where(mine(activities))
			.orderBy(desc(activities.startedAt))
			.limit(1)
			.get()?.at,
		db
			.select({ at: runs.startedAt })
			.from(runs)
			.where(mineAnd(runs, isNull(runs.deletedAt)))
			.orderBy(desc(runs.startedAt))
			.limit(1)
			.get()?.at,
	].filter((x): x is number => x != null);
	if (last.length === 0) return null;
	return today - localDay(Math.max(...last), tz);
}

/** This week's stored plan, generated on first read from last week's reality (§6.2). */
/** Where the walk-to-run path stands, with this week's runs from the run plan. */
function runPathOf(p: HealthProfile, now: number) {
	// "Show running" off pauses the path in her week: walks fill her minutes. The run plan and
	// her choice stay, and the runs come back when she turns it on.
	if (!p.runPath || !getUiPrefs().running)
		return { path: "off" as const, week: null };
	const week = runWeekForHealth(now);
	if (healthRunHold(now)) return { path: "held" as const, week };
	return week
		? { path: "active" as const, week }
		: { path: "setup" as const, week: null };
}

/** What the planner needs for this week, with the walk-run path as it stands now. */
function planInputFor(
	p: HealthProfile,
	mode: HealthMode,
	today: number,
	flags: string[],
	run: ReturnType<typeof runPathOf>,
	now: number,
): PlanInput {
	const last = historyOf(isoOf(weekOf(today) - 7), p.tz);
	const before = historyOf(isoOf(weekOf(today) - 14), p.tz);
	const off = daysOff(today, p.tz);
	return {
		profile: p,
		mode,
		weekStart: isoOf(weekOf(today)),
		last,
		before,
		energyLow: flags.includes("ENERGY_TREND_LOW"),
		maintenance: flags.includes("PERSISTENT_LOW_ENERGY"),
		daysOff: last ? off : null,
		run:
			run.path === "off"
				? null
				: {
						path: run.path,
						runMinutes: run.week?.week === weekOf(today) ? run.week.minutes : 0,
					},
		glutes: legsFirst({ p, mode, now }),
	};
}

const storedWeek = (weekStart: string) =>
	db
		.select()
		.from(planWeeks)
		.where(mineAnd(planWeeks, eq(planWeeks.weekStart, weekStart)))
		.get();

function weekPlan(
	p: HealthProfile,
	mode: HealthMode,
	today: number,
	flags: string[],
	run: ReturnType<typeof runPathOf>,
	now: number,
) {
	const weekStart = isoOf(weekOf(today));
	const row = storedWeek(weekStart);
	if (row) return row;
	const plan = planWeek(planInputFor(p, mode, today, flags, run, now));
	return (
		db
			.insert(planWeeks)
			.values({
				userId: uid(),
				id: crypto.randomUUID(),
				weekStart,
				targets: plan.targets,
				queue: plan.queue,
				reasons: plan.reasons,
			})
			.onConflictDoNothing()
			.returning()
			.get() ?? storedWeek(weekStart)
	);
}

/**
 * The third strength session belongs to "Legs and glutes first": when that rests in the middle
 * of a week, the last session she hasn't done leaves the week.
 */
function withoutThird(
	row: typeof planWeeks.$inferSelect,
	done: ReadonlySet<string>,
	now: number,
): typeof planWeeks.$inferSelect {
	const strength = row.queue.filter((q) => q.kind === "strength" && !q.extra);
	const third = strength.findLast((q) => !done.has(q.id));
	if (strength.length <= HEALTH.strengthN || !third) return row;
	const next = {
		targets: { ...row.targets, strengthN: strength.length - 1 },
		queue: row.queue.filter((q) => q.id !== third.id),
		updatedAt: now,
	};
	db.update(planWeeks).set(next).where(owned(planWeeks, row.id)).run();
	return { ...row, ...next };
}

/**
 * Runs came into this week or left it (Show running on or off): refit the walks to the runs
 * now in it and keep the rest of her week (moves, skips, changes and done sessions) as it is.
 * No stored week yet: the next read plans it from scratch.
 */
export function refitHealthWeek(now = Date.now()): void {
	const p = goalOf().health;
	if (!p) return;
	const today = localDay(now, p.tz);
	const row = storedWeek(isoOf(weekOf(today)));
	if (!row) return;
	const mode = healthMode(p, now);
	const flags = wellness(checkinsSince(isoOf(today - 27)), isoOf(today)).flags;
	const run = runPathOf(p, now);
	const fresh = planWeek(planInputFor(p, mode, today, flags, run, now));
	const done = weekDone(row.weekStart, p.tz).done;
	db.update(planWeeks)
		.set({
			queue: refitWalks(row.queue, fresh.queue, done),
			reasons: fresh.reasons,
			updatedAt: now,
		})
		.where(owned(planWeeks, row.id))
		.run();
}

export const itemInput = z.object({
	status: z.enum(["planned", "skipped"]).optional(),
	version: z.enum(["full", "short"]).optional(),
	day: weekdayZ.optional(),
	modality: z.enum(ACTIVITY_KINDS).optional(),
});

/** Skip, shorten, move or change the modality of one item in this week's queue. */
export function updateItem(
	id: string,
	patch: z.infer<typeof itemInput>,
	now = Date.now(),
) {
	const { health: p } = goalOf();
	if (!p) throw new HttpError(409, "no health profile");
	const weekStart = isoOf(weekOf(localDay(now, p.tz)));
	const row = db
		.select()
		.from(planWeeks)
		.where(mineAnd(planWeeks, eq(planWeeks.weekStart, weekStart)))
		.get();
	const item = row?.queue.find((q) => q.id === id);
	if (!row || !item) throw new HttpError(404, "not found");
	if (patch.modality && item.kind !== "aerobic")
		throw new HttpError(400, "only aerobic sessions have a modality");
	const queue = row.queue.map((q) =>
		q.id === id
			? {
					...q,
					...(patch.status ? { status: patch.status } : {}),
					...(patch.version
						? {
								version: patch.version,
								minutes: patch.version === "short" ? 10 : q.minutes,
							}
						: {}),
					...(patch.day != null ? { day: patch.day as Weekday } : {}),
					...(patch.modality ? { modality: patch.modality } : {}),
					...(patch.day != null || patch.modality || patch.version
						? { edited: true }
						: {}),
				}
			: q,
	);
	db.update(planWeeks)
		.set({ queue, updatedAt: now })
		.where(owned(planWeeks, row.id))
		.run();
	return queue.find((q) => q.id === id) as QueueItem;
}

export const extraItemInput = z.object({
	kind: z.enum(["strength", "mobility", "aerobic"]),
	day: weekdayZ,
});

/** Minutes of a session she adds, by kind, when her week has none of that kind to copy. */
const EXTRA_MINUTES = { strength: 20, mobility: 8, aerobic: 20 } as const;
const EXTRA_PREFIX = {
	strength: "S-X",
	mobility: "MX",
	aerobic: "WX",
} as const;

/**
 * Add a session on top of her week, today or later: built like her planned ones (her mode's
 * limits apply, an easy version in a conservative mode). Never a second strength session on a
 * day; nothing while her mode pauses training. Runs come only from the run plan.
 */
export function addExtraItem(
	input: z.infer<typeof extraItemInput>,
	now = Date.now(),
): QueueItem {
	const { health: p } = goalOf();
	if (!p) throw new HttpError(409, "no health profile");
	if (healthMode(p, now) === "blocked")
		throw new HttpError(409, "training is paused");
	const todayN = localDay(now, p.tz);
	if (input.day < weekday(todayN))
		throw new HttpError(400, "add it to today or a later day");
	const weekStart = isoOf(weekOf(todayN));
	const row = storedWeek(weekStart);
	if (!row) throw new HttpError(409, "no week plan yet");
	const day = input.day as Weekday;
	const live = row.queue.filter((q) => q.status === "planned" && !q.dropped);
	if (live.some((q) => q.extra && q.kind === input.kind && q.day === day))
		throw new HttpError(409, "that day already has one");
	const done = weekDone(weekStart, p.tz);
	// Her week as Today shows it (after a reshuffle): a strength session planned on the day,
	// or one done that day, takes it.
	const shown = healthToday(now)?.queue ?? [];
	if (
		input.kind === "strength" &&
		(shown.some(
			(q) =>
				q.kind === "strength" &&
				q.day === day &&
				!q.done &&
				q.status === "planned" &&
				!q.dropped,
		) ||
			done.strengthDays.has(isoOf(dayOf(weekStart) + day)))
	)
		throw new HttpError(409, "that day already has a strength session");
	const same = row.queue.filter((q) => q.kind === input.kind && !q.extra);
	// Strength: the next of her sessions (A, B, ...) not done yet, so it isn't one she just did.
	const label =
		input.kind === "strength"
			? (same.find((q) => !done.done.has(q.id))?.label ?? same[0]?.label ?? "A")
			: null;
	const prefix = EXTRA_PREFIX[input.kind];
	let n = 1;
	while (row.queue.some((q) => q.id === `${prefix}${n}`)) n += 1;
	const item: QueueItem = {
		id: `${prefix}${n}`,
		kind: input.kind,
		label,
		minutes: same[0]?.minutes ?? EXTRA_MINUTES[input.kind],
		modality:
			input.kind === "aerobic"
				? (same[0]?.modality ?? modalities(p)[0] ?? "brisk_walk")
				: null,
		day,
		version: "full",
		status: "planned",
		extra: true,
	};
	db.update(planWeeks)
		.set({ queue: sortQueue([...row.queue, item]), updatedAt: now })
		.where(owned(planWeeks, row.id))
		.run();
	return item;
}

/** Take back a session she added that isn't done. */
export function removeExtraItem(id: string, now = Date.now()): void {
	const { health: p } = goalOf();
	if (!p) throw new HttpError(409, "no health profile");
	const weekStart = isoOf(weekOf(localDay(now, p.tz)));
	const row = storedWeek(weekStart);
	const item = row?.queue.find((q) => q.id === id);
	if (!row || !item?.extra) throw new HttpError(404, "not found");
	if (weekDone(weekStart, p.tz).done.has(id))
		throw new HttpError(409, "it is done");
	db.update(planWeeks)
		.set({ queue: row.queue.filter((q) => q.id !== id), updatedAt: now })
		.where(owned(planWeeks, row.id))
		.run();
}

// --- pattern states and sessions ---

/** A set's reps, and the reps left when it was rated. */
type Rated = { reps: number; left: number | null };

/**
 * How an exercise felt, from the reps left on its sets: the middle one. Easy only when every set
 * was rated, as one that wasn't may have been the hard one, and none was hard. `most`: the reps
 * the hardest set had in it, those done and those left. Null when no set was rated.
 */
function ratedAs(
	sets: readonly Rated[],
): Pick<Exposure, "effort" | "most"> | null {
	const left = sets.flatMap((x) => x.left ?? []).sort((a, b) => a - b);
	const [hardest] = left;
	if (hardest == null) return null;
	const mid = (left.length - 1) / 2;
	const middle =
		((left[Math.floor(mid)] as number) + (left[Math.ceil(mid)] as number)) / 2;
	const effort = effortOf(middle);
	const sure = left.length === sets.length && effortOf(hardest) !== "hard";
	return {
		effort: effort === "easy" && !sure ? "good" : effort,
		most: Math.min(...sets.map((x) => x.reps + (x.left ?? 0))),
	};
}

/** Her logged exercises: by health slot, and by exercise wherever they were done. */
type Logged = {
	slots: ReadonlyMap<string, Exposure[]>;
	exercises: ReadonlyMap<string, { slot: string | null; e: Exposure }[]>;
};

function exposures(): Logged {
	const rows = db
		.select({
			entry: sessionExercises.id,
			slot: sessionExercises.slot,
			exerciseId: sessionExercises.exerciseId,
			replaced: sessionExercises.replacedExerciseId,
			effort: sessionExercises.effort,
			at: sessions.startedAt,
			reps: setLogs.reps,
			seconds: setLogs.seconds,
			kg: setLogs.weightKg,
			band: setLogs.band,
			rpe: setLogs.rpe,
			rir: setLogs.rir,
			type: setLogs.setType,
		})
		.from(sessionExercises)
		.innerJoin(sessions, eq(sessions.id, sessionExercises.sessionId))
		.innerJoin(setLogs, eq(setLogs.sessionExerciseId, sessionExercises.id))
		.where(
			and(
				mine(sessionExercises),
				isNull(sessionExercises.deletedAt),
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				isNull(setLogs.deletedAt),
				isNotNull(setLogs.completedAt),
				ne(setLogs.setType, "warmup"),
			),
		)
		.orderBy(asc(sessions.startedAt), asc(setLogs.position))
		.all();
	type Entry = { slot: string | null; e: Exposure; sets: Rated[] };
	const byEntry = new Map<string, Entry>();
	for (const r of rows) {
		const cur: Entry = byEntry.get(r.entry) ?? {
			slot: r.slot,
			sets: [],
			e: {
				at: r.at,
				exerciseId: r.exerciseId,
				reps: [],
				seconds: [],
				kg: null,
				band: null,
				effort: (EFFORTS as readonly string[]).includes(r.effort ?? "")
					? (r.effort as Exposure["effort"])
					: null,
				replaced: r.replaced,
			},
		};
		if (r.reps != null) cur.e.reps.push(r.reps);
		if (r.seconds != null) cur.e.seconds.push(r.seconds);
		if (r.kg != null) cur.e.kg = Math.max(cur.e.kg ?? 0, r.kg);
		if (r.band) cur.e.band = r.band;
		// A hold's rating is never used, and a drop set is meant to be hard.
		if (r.reps != null && r.seconds == null && r.type !== "drop")
			cur.sets.push({ reps: r.reps, left: rirOf(r) });
		byEntry.set(r.entry, cur);
	}
	for (const { e, sets } of byEntry.values()) Object.assign(e, ratedAs(sets));
	const slots = new Map<string, Exposure[]>();
	const exercisesDone = new Map<
		string,
		{ slot: string | null; e: Exposure }[]
	>();
	const push = <T>(m: Map<string, T[]>, k: string, x: T) => {
		const list = m.get(k);
		if (list) list.push(x);
		else m.set(k, [x]);
	};
	for (const x of byEntry.values()) {
		if (x.slot) push(slots, x.slot, x.e);
		push(exercisesDone, x.e.exerciseId, x);
	}
	return { slots, exercises: exercisesDone };
}

/** The movement an exercise outside the plan belongs to: its ladder, else its main muscle. */
const MUSCLE_PATTERN: Record<string, Pattern> = {
	quadriceps: "squat",
	hamstrings: "hinge",
	glutes: "glute",
	chest: "push",
	shoulders: "push",
	lats: "pull",
	"middle back": "pull",
	abdominals: "core",
	abductors: "abduct",
};

function patternsOf(ids: string[]): (id: string) => Pattern | null {
	const onLadder = new Map<string, Pattern>();
	for (const p of PATTERNS)
		for (const r of Object.values(LADDERS[p]).flat())
			if (!onLadder.has(r.ex)) onLadder.set(r.ex, p);
	const rest = ids.filter((id) => !onLadder.has(id));
	const muscle = new Map(
		db
			.select({ id: exerciseMuscles.exerciseId, m: exerciseMuscles.muscle })
			.from(exerciseMuscles)
			.where(
				and(
					inArray(exerciseMuscles.exerciseId, rest.length ? rest : [""]),
					eq(exerciseMuscles.role, "primary"),
				),
			)
			.all()
			.map((r) => [r.id, r.m]),
	);
	return (id) =>
		onLadder.get(id) ?? MUSCLE_PATTERN[muscle.get(id) ?? ""] ?? null;
}

/**
 * Her ratings of a movement in the workouts that don't count in the slot itself, oldest first.
 * Squats and lunges are the same legs, between the gym and home; within one place they take turns
 * and each goes by its own ratings. With `glutes`, hip thrusts are no hinge, whatever slot they
 * were logged in.
 */
function feltElsewhere(
	pattern: Pattern,
	level: EquipLevel,
	logged: Logged,
	patternOf: (id: string) => Pattern | null,
	glutes: boolean,
): Felt[] {
	const hips = (p: string | null | undefined, id: string) =>
		p === "hinge" || p === "glute"
			? glutes && (p === "glute" || isGluteExercise(id))
				? "glute"
				: "hinge"
			: p;
	const byTime = new Map<number, Felt>();
	for (const { slot, e } of [...logged.exercises.values()].flat()) {
		if (!e.effort) continue;
		const [planned, where] = slot?.split("@") ?? [patternOf(e.exerciseId)];
		const p = hips(planned, e.exerciseId);
		if (where === level && p === pattern) continue;
		const legs =
			where !== level &&
			((p === "squat" && pattern === "lunge") ||
				(p === "lunge" && pattern === "squat"));
		if (p !== pattern && !legs) continue;
		// In one workout the harder one counts.
		const known = byTime.get(e.at);
		if (known && EFFORTS.indexOf(known.effort) >= EFFORTS.indexOf(e.effort))
			continue;
		byTime.set(e.at, { at: e.at, effort: e.effort });
	}
	return [...byTime.values()].sort((a, b) => a.at - b.at);
}

/** How far back a weight she lifted outside the gym slot still says what to start with. */
const KNOWN_WEIGHT_DAYS = 42;

/**
 * A gym slot's logs with what she has done on the same exercises elsewhere: a saved workout at
 * the gym, or a home day until she has done it at the gym. Never from another exercise.
 */
function withOutside(
	own: readonly Exposure[],
	ladder: readonly { ex: string }[],
	logged: Logged,
	now: number,
): Exposure[] {
	const counted = new Set(own);
	const more = ladder.flatMap(({ ex }) => {
		const first = own.find((e) => e.exerciseId === ex)?.at ?? now;
		return (logged.exercises.get(ex) ?? [])
			.filter(
				({ slot, e }) =>
					!counted.has(e) && e.kg != null && (slot == null || e.at < first),
			)
			.map(({ e }) => ({
				...e,
				outside: true,
				old: e.at < first - KNOWN_WEIGHT_DAYS * 86_400_000,
			}));
	});
	return [...own, ...more].sort((a, b) => a.at - b.at);
}

const LOAD_STEP: Record<string, number> = {
	dumbbell: 2,
	barbell: 2.5,
	cable: 2.5,
	machine: 5,
};

function loadKinds(ids: string[]): (id: string) => LoadKind {
	const types = new Map(
		db
			.select({ id: exercises.id, t: exercises.loadType })
			.from(exercises)
			.where(inArray(exercises.id, ids.length ? ids : [""]))
			.all()
			.map((r) => [r.id, r.t]),
	);
	return (id) => {
		const t = types.get(id) ?? "bodyweight";
		if (t === "band") return { kind: "band" };
		const step = LOAD_STEP[t];
		return step ? { kind: "kg", step } : { kind: "bw" };
	};
}

const OVERRIDES_KEY = "health.overrides";

/** Exercise swaps she chose per slot (`pattern@level` → exercise id). */
export function overrides(): Record<string, string> {
	const row = db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, OVERRIDES_KEY)))
		.get();
	return (row?.value as Record<string, string> | undefined) ?? {};
}

export function setOverride(slot: string, exerciseId: string | null) {
	const next = { ...overrides() };
	if (exerciseId) next[slot] = exerciseId;
	else delete next[slot];
	db.insert(userSettings)
		.values({ userId: uid(), key: OVERRIDES_KEY, value: next })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value: next },
		})
		.run();
}

const HARDER_KEY = "health.harder";
/** Requests kept per slot (the latest; older ones are long replayed into the logs). */
const HARDER_KEEP = 20;

/** Her "Harder version" requests per slot (`pattern@level` → requests, oldest first). */
export function harderRequests(): Record<string, Bump[]> {
	const row = db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, HARDER_KEY)))
		.get();
	return (row?.value as Record<string, Bump[]> | undefined) ?? {};
}

/** Record a request (validated by the caller); a swap to an easier version in the slot ends. */
export function addHarderRequest(slot: string, exerciseId: string, at: number) {
	const next = { ...harderRequests() };
	next[slot] = [...(next[slot] ?? []), { at, exerciseId }].slice(-HARDER_KEEP);
	db.insert(userSettings)
		.values({ userId: uid(), key: HARDER_KEY, value: next })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value: next },
		})
		.run();
	setOverride(slot, null);
}

export type StatesCtx = {
	p: HealthProfile;
	mode: HealthMode;
	hold: boolean;
	/**
	 * At the gym only low energy holds the weights: what she did there says how it went, and with
	 * one gym day a week a few missed walks would otherwise stop them for good.
	 */
	gymHold?: boolean;
	/** Which of the two gym versions (default: the one after the last she did). */
	turn?: "A" | "B";
	now: number;
};

/**
 * The gym version that is next: not the one of the last session, which its pull tells, or else
 * its small machine. A swap in the workout doesn't change whose turn it was, and an exercise
 * pinned in the plan says nothing.
 */
function gymTurn(logged: Logged): "A" | "B" {
	const pinned = overrides();
	let next: "A" | "B" = "A";
	let at = 0;
	for (const p of ["abduct", "pull"] as const) {
		if (pinned[`${p}@gym`]) continue;
		for (const e of logged.slots.get(`${p}@gym`) ?? []) {
			const ex = e.replaced ?? e.exerciseId;
			const rung = LADDERS[p].gym?.find((r) => r.ex === ex);
			if (e.at < at || !(rung?.main || rung?.turn)) continue;
			at = e.at;
			next = rung.turn ? "A" : "B";
		}
	}
	return next;
}

/**
 * Patterns kept on reps only: light, pregnancy or postpartum mode, or an amber flag (or a joint
 * she named in the screen) on one of the pattern's regions.
 */
export function conservativePatterns(
	c: Pick<StatesCtx, "p" | "mode" | "now">,
	flags = activePainFlags(c.now),
): Set<Pattern> {
	const amber = new Set<string>([
		...flags.filter((f) => f.level === "amber").map((f) => f.region as string),
		...c.p.screen.regions,
	]);
	return new Set(
		PATTERNS.filter(
			(pattern) =>
				conservativeMode(c.mode) ||
				PATTERN_REGIONS[pattern].some((r) => amber.has(r)),
		),
	);
}

type LimitsCtx = Pick<StatesCtx, "p" | "mode" | "now">;

/**
 * "Legs and glutes first" is on: her choice, in a normal plan, with no pain flag (or joint she
 * named in the screen) anywhere the extra leg work would load.
 */
export function legsFirst(
	c: LimitsCtx,
	flags = activePainFlags(c.now),
): boolean {
	if (c.p.focus !== "glutes" || c.mode !== "normal") return false;
	const held = new Set<string>([
		...flags.map((f) => f.region as string),
		...c.p.screen.regions,
	]);
	return !PATTERNS.some(
		(p) => isLower(p) && PATTERN_REGIONS[p].some((r) => held.has(r)),
	);
}

/** The ladder filter for her plan as it is now. */
export const ladderFilter = (
	c: LimitsCtx,
	flags = activePainFlags(c.now),
): LadderFilter => ({
	...filterOf(c.p),
	glutes: legsFirst(c, flags),
	noBarbell: conservativeMode(c.mode) || isSore(c.p, flags),
});

/** Something hurts, or a joint named in the screen does. */
const isSore = (p: HealthProfile, flags: readonly unknown[]) =>
	flags.length > 0 || p.screen.regions.length > 0;

/**
 * What counts in a slot. Bridges and hip thrusts move between the hinge and the glute slot with
 * her focus: the glute slot goes on from what she did on them as a hinge, and the hinge slot
 * leaves them out while the glute slot has them.
 */
function loggedIn(
	pattern: Pattern,
	level: EquipLevel,
	{ slots: logged }: Logged,
	glutes: boolean,
): Exposure[] {
	const own = logged.get(`${pattern}@${level}`) ?? [];
	if (pattern === "hinge" && glutes)
		return own.filter((e) => !isGluteExercise(e.exerciseId));
	if (pattern !== "glute") return own;
	const asHinge = (logged.get(`hinge@${level}`) ?? []).filter((e) =>
		isGluteExercise(e.exerciseId),
	);
	return [...asHinge, ...own].sort((a, b) => a.at - b.at);
}

/**
 * Every pattern's current rung at an equipment level; red-flagged regions are left out. With
 * `swaps`, a swap she chose replaces the rung while it is still on her filtered ladder at or
 * below that rung (equipment or progress can retire it); without, the plan's own rungs.
 */
export function patternStates(
	c: StatesCtx,
	level: EquipLevel,
	logged = exposures(),
	swaps?: Readonly<Record<string, string>>,
	bumps: Readonly<Record<string, readonly Bump[]>> = harderRequests(),
): Map<Pattern, PatternState> {
	const flags = activePainFlags(c.now);
	const red = new Set(
		flags.filter((f) => f.level === "red").map((f) => f.region as string),
	);
	const kept = conservativePatterns(c, flags);
	const filter = ladderFilter(c, flags);
	const kg = filter.kg ?? [];
	const sore = isSore(c.p, flags);
	const tier = activityTier(c.p);
	const older = c.p.ageBand === "65+";
	const easiest = c.mode === "light" || c.mode === "postpartum";
	const ladders = new Map(
		PATTERNS.map((p) => [p, ladderFor(p, level, filter)]),
	);
	const loadOf = loadKinds([...ladders.values()].flat().map((r) => r.ex));
	const second = (c.turn ?? gymTurn(logged)) === "B";
	const patternOf = patternsOf([...logged.exercises.keys()]);
	const trainedAt = Math.max(
		0,
		...[...logged.exercises.values()].map((xs) => xs.at(-1)?.e.at ?? 0),
	);
	const out = new Map<Pattern, PatternState>();
	for (const pattern of PATTERNS) {
		const regions = PATTERN_REGIONS[pattern];
		if (regions.some((r) => red.has(r))) continue;
		const ladder = ladders.get(pattern) ?? [];
		if (ladder.length === 0) continue;
		const slot = `${pattern}@${level}`;
		const lower = isLower(pattern);
		const conservative = kept.has(pattern);
		// The start test places her higher, never lower. Ticks don't count where the plan is kept
		// easy, nor with pain anywhere: the other exercises can load a sore back too.
		const tested = !conservative && !sore && passedTest(pattern, c.p.canDo);
		const from = easiest ? 0 : startRank(tier, pattern, older);
		const untested = startOn(pattern, level, filter, from, null);
		const placed = tested
			? startOn(pattern, level, filter, from, { older })
			: untested;
		const gymAt = gymStart(level, ladder);
		const inSlot = loggedIn(pattern, level, logged, filter.glutes === true);
		const own =
			gymAt >= 0 ? withOutside(inSlot, ladder, logged, c.now) : inSlot;
		// A tick made after she began lower down moves nothing: there the logs decide.
		const first = own[0];
		const began =
			!first ||
			gymAt >= 0 ||
			ladder.findLastIndex((r) => r.ex === first.exerciseId) >= placed;
		const sets = c.p.activity.strengthDays === 0 ? 1 : HEALTH.setsStart[tier];
		// What she has shown she can do starts at two sets, like somebody who trains.
		const two =
			tested &&
			(began || first.reps.length + first.seconds.length >= HEALTH.setsTested);
		const ctx: ProgressCtx = {
			pattern,
			level,
			ladder,
			startRank: began ? placed : untested,
			startSets: two ? Math.max(sets, HEALTH.setsTested) : sets,
			conservative,
			// At the gym pain anywhere also keeps the weights where they are.
			hold: gymAt >= 0 ? (c.gymHold ?? c.hold) || flags.length > 0 : c.hold,
			tz: c.p.tz,
			second,
			elsewhere: feltElsewhere(
				pattern,
				level,
				logged,
				patternOf,
				filter.glutes === true,
			),
			trainedAt,
			// Placed at the bottom by her answers: an easy first time moves two rungs. Not at
			// 65+ on the legs and hips, which already start one easier for a reason.
			fastStart: !easiest && tier === "inactive" && !(older && lower),
			tested: tested && !(older && (lower || gymAt >= 0)),
			lightest: sore,
			bands: c.p.equipment.bands,
			dumbbellsKg: kg,
			loadOf,
			now: c.now,
		};
		let s = replay(ctx, own, bumps[slot] ?? []);
		const swap = swaps?.[slot];
		const at = swap ? ladder.findIndex((r) => r.ex === swap) : -1;
		if (at >= 0 && at <= swapTop(level, ladder, s.rank))
			s = swapTo(ctx, s, at, own);
		out.set(pattern, s);
	}
	return out;
}

// --- today ---

/** Everything the Today screen needs for the Health & energy goal; null for other goals. */
export function healthToday(now = Date.now()): HealthDto | null {
	const { goal, health: p } = goalOf();
	if (goal !== "health" || !p) return null;
	const mode = healthMode(p, now);
	const todayN = localDay(now, p.tz);
	const today = isoOf(todayN);
	const wd = weekday(todayN) as Weekday;
	const checkins = checkinsSince(isoOf(todayN - 27));
	const well = wellness(checkins, today);
	const run = runPathOf(p, now);
	const stored = weekPlan(p, mode, todayN, well.flags, run, now);
	if (!stored) throw new HttpError(500, "week plan");
	const done = weekDone(stored.weekStart, p.tz);
	const glutes = legsFirst({ p, mode, now });
	const row = glutes ? stored : withoutThird(stored, done.done, now);
	const strengthToday = done.strengthDays.has(today);
	// The day after a heavy leg day is no strength day: today after yesterday's, tomorrow after
	// today's.
	const legDays = heavyLegDays(todayN, p.tz);
	const legsRest = legDays.has(todayN - 1);
	const shuffled = reshuffle(
		row.queue,
		done.done,
		wd,
		p,
		strengthToday,
		new Set([...legDays].map((d) => wd + d + 1 - todayN)),
	);
	const runs = runItems(run, row.weekStart, wd, done.done);
	for (const r of runs) if (r.done) done.done.add(r.id);
	const queue = sortQueue([...shuffled.queue, ...runs]);
	const runOf = new Map(runs.map((r) => [r.id, r.run]));
	const next =
		mode === "blocked"
			? null
			: nextUp(queue, done.done, strengthToday, wd, legsRest);
	const checkin = checkins.find((c) => c.date === today) ?? null;
	const earlier = checkins.filter((c) => c.date !== today);
	const off = daysOff(todayN, p.tz);
	const last = historyOf(isoOf(weekOf(todayN) - 7), p.tz);
	const lowEnergy = well.flags.includes("ENERGY_TREND_LOW");
	const hold = lowEnergy || (last != null && last.completion < 0.7);
	const logged = exposures();
	const easy = conservativeMode(mode);
	const glutesRest = !glutes && mode === "normal" && p.focus === "glutes";
	const sessionsOut: HealthDto["sessions"] = {};
	const ovr = overrides();
	const onGymDay = (q: QueueItem) => levelForDay(p, q.day) === "gym";
	// A session planned for the gym stays the gym one, also when she looks at it the day before.
	const levelOf = (q: QueueItem) =>
		levelForDay(p, q.id === next?.id && !onGymDay(q) ? wd : q.day);
	// From one weekly gym day to the next is no time away.
	const welcomeBack =
		off != null &&
		off >=
			(next?.kind === "strength" && levelOf(next) === "gym"
				? HEALTH.reentryDays
				: HEALTH.welcomeBackDays);
	// The two gym versions take turns, from the one she did last.
	let turn = gymTurn(logged);
	let mobilityN = 0;
	for (const q of queue) {
		if (q.kind === "mobility") mobilityN += 1;
		if (done.done.has(q.id) || q.status !== "planned" || q.dropped) continue;
		if (q.kind === "strength" && q.label) {
			const level = levelOf(q);
			const gym = level === "gym";
			const states = patternStates(
				{ p, mode, hold, gymHold: lowEnergy, turn, now },
				level,
				logged,
				ovr,
			);
			const label = gym ? turn : q.label;
			if (gym) turn = turn === "A" ? "B" : "A";
			const build = (version: "full" | "short", e: boolean): SessionPlan =>
				strengthSession({
					label,
					minutes: q.minutes,
					version,
					states,
					easy: e,
					glutes,
					glutesRest,
				});
			sessionsOut[q.id] = {
				full: build(
					welcomeBack && q.id === next?.id ? "short" : q.version,
					easy,
				),
				short: build("short", easy || checkin != null),
			};
		} else if (q.kind === "mobility") {
			const plan = mobilitySession({
				n: mobilityN,
				filter: filterOf(p),
				balance: balanceTarget(p) > 0,
			});
			sessionsOut[q.id] = { full: plan, short: plan };
		}
	}
	// A run's options come from the run plan's own reading of the check-in, so Today and /run
	// offer the same ones.
	const runDay = run.path === "active" ? runDayAdjustment(todayN) : null;
	const adjust =
		next?.kind === "run"
			? runDay
			: checkin && next
				? adjustToday(next.kind, checkin, earlier)
				: null;
	const activeDays = new Set<string>();
	for (const a of db
		.select({ date: activities.date })
		.from(activities)
		.where(mineAnd(activities, gte(activities.date, isoOf(todayN - 60))))
		.all())
		activeDays.add(a.date);
	return {
		profile: p,
		mode,
		today,
		weekday: wd,
		weekStart: row.weekStart,
		targets: row.targets,
		noBarbell: ladderFilter({ p, mode, now }).noBarbell === true,
		reasons: [...row.reasons, ...shuffled.reasons],
		queue: queue.map((q) => ({
			...q,
			done: done.done.has(q.id),
			gym: q.kind === "strength" && levelOf(q) === "gym",
			date: isoOf(dayOf(row.weekStart) + q.day),
			...(runOf.has(q.id) ? { run: runOf.get(q.id) } : {}),
		})),
		nextUp: next?.id ?? null,
		progress: {
			movementMin: done.movementMin,
			strength: done.strength,
			mobility: done.mobility,
			movedDays: done.movedDays.size,
		},
		activities: done.activities,
		checkin,
		checkins: earlier,
		adjust,
		runDay,
		flags: well.flags,
		pattern: energyPattern(checkinsSince(isoOf(todayN - 90)), activeDays),
		welcomeBack,
		sessions: sessionsOut,
		runPath: run.path,
		reminders: healthReminders(now),
	};
}

/**
 * This week's runs from the run plan as queue items (`R1`, `R2`, ... by the plan's order). The
 * run plan keeps its caps, pain gate and days; a run her mode holds becomes a walk of the same
 * minutes (§5.3–5.4), one the pain gate or the scheduler blocks is shown as dropped. Done is the
 * run logged, or the walk she logged in its place.
 */
function runItems(
	run: ReturnType<typeof runPathOf>,
	weekStart: string,
	today: Weekday,
	done: ReadonlySet<string>,
): (QueueItem & Pick<HealthQueueItem, "run"> & { done: boolean })[] {
	const start = dayOf(weekStart);
	if (run.path === "off" || run.path === "setup" || run.week?.week !== start)
		return [];
	const held = run.path === "held";
	return run.week.runs.map((r) => {
		const id = runItemId(r.index);
		const at = r.day != null && r.day >= start && r.day < start + 7;
		const blocked = r.status === "blocked";
		// Held by her mode: a walk of the same minutes. A pain-gate or sick-day block drops it.
		const walk = held && heldOnly(r);
		return {
			id,
			kind: walk ? "aerobic" : "run",
			label: null,
			minutes: r.minutes,
			modality: walk
				? "brisk_walk"
				: r.type === "walk_run"
					? "walk_run"
					: "easy_run",
			day: (at ? (r.day as number) - start : today) as Weekday,
			version: "full",
			status: "planned",
			...((blocked && !walk) || r.dropped ? { dropped: true } : {}),
			done: r.status === "done" || done.has(id),
			run: {
				key: r.key,
				type: r.type,
				runId: r.doneRunId,
				held: walk,
				note: blocked
					? (r.reasons.find(
							(x) =>
								x.code === "red_rest" ||
								x.code === "pain_flag" ||
								x.code === "ill_rest" ||
								x.code.startsWith("health_"),
						)?.text ?? null)
					: null,
			},
		};
	});
}
