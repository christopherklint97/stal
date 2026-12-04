// "How your plan adapts": what the rules engine decided after each workout, and when the optional
// AI coach runs. The engine log is written once when a session finishes (src/server/sync.ts); it
// records the engine's own output (the same `prescriptionFor` Today and the logger use) and is
// never read back by the engine. Everything here reads the current user only.
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	activities,
	aiCalls,
	coachDrafts,
	coachReviews,
	dailyCheckins,
	engineDecisions,
	routineExercises,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { readinessLevel } from "#/engine/readiness.ts";
import {
	heldOf,
	isTimedEntry,
	isTimedSet,
	timedTarget,
} from "#/engine/timed.ts";
import type {
	AdaptDto,
	EngineChecks,
	EngineDecision,
	EngineDecisionDto,
	ExerciseDecision,
	ProgrammeDto,
} from "#/lib/api-types.ts";
import { ctxFor, prescriptionFor } from "#/lib/workout.ts";
import { coachEnabled, coachSettings, monthSpend } from "./coach/client.ts";
import { localTime } from "./coach/review.ts";
import { weekStartUtc } from "./coach/tools.ts";
import { mine, mineAnd, owned, uid } from "./context.ts";
import {
	engineState,
	exerciseInfos,
	liftStates,
	recentCheckins,
} from "./engine.ts";
import { env } from "./env.ts";
import { listExercises } from "./exercises.ts";
import { goalOf } from "./goal.ts";
import { performanceSummary } from "./history.ts";
import { activeConfig, activeProgramme } from "./programme.ts";
import { getSettings } from "./settings.ts";

// --- the decision -------------------------------------------------------------------------

type Plan = {
	sets: number;
	repMin: number;
	repMax: number;
	targetRir: number | null;
	targetLoadKg: number | null;
	role: "main" | "secondary" | "accessory";
};

/** The plan the exercise will next be done with, and the programme session it belongs to. */
function nextPlan(
	exerciseId: string,
	programme: ProgrammeDto | null,
	routineId: string | null,
	entry: {
		targetSets: number | null;
		targetRepMin: number | null;
		targetRepMax: number | null;
		targetRir: number | null;
		targetLoadKg: number | null;
	},
	doneSets: number,
): { plan: Plan; routineId: string | null } {
	// The next programme session with this exercise: what Today will show for it.
	const planned = programme?.sessions
		.filter((s) => !s.doneSessionId)
		.sort((a, b) => a.week - b.week || a.day - b.day)
		.find((s) => s.exercises.some((e) => e.exerciseId === exerciseId));
	const item = planned?.exercises.find((e) => e.exerciseId === exerciseId);
	if (planned && item) return { plan: item, routineId: planned.id };
	// Otherwise the routine this session came from, as it is now.
	if (routineId) {
		const r = db
			.select()
			.from(routineExercises)
			.where(
				mineAnd(
					routineExercises,
					eq(routineExercises.routineId, routineId),
					eq(routineExercises.exerciseId, exerciseId),
				),
			)
			.get();
		if (r)
			return {
				plan: {
					sets: r.sets,
					repMin: r.repMin,
					repMax: r.repMax,
					targetRir: r.targetRir,
					targetLoadKg: r.targetLoadKg,
					role: r.role as Plan["role"],
				},
				routineId: null,
			};
	}
	// A free session: the targets it was logged with (the logger's defaults otherwise).
	return {
		plan: {
			sets: entry.targetSets ?? Math.max(1, doneSets),
			repMin: entry.targetRepMin ?? 8,
			repMax: entry.targetRepMax ?? 12,
			targetRir: entry.targetRir ?? 2,
			targetLoadKg: entry.targetLoadKg,
			role: "accessory",
		},
		routineId: null,
	};
}

/**
 * What the engine decides after `sessionId` (finished, the current user's): next time's
 * prescription per lifted exercise and the checks. Null when there is nothing to decide (not
 * finished, deleted, the Health & energy goal, or no completed lifting sets).
 */
export function buildDecision(
	sessionId: string,
	now = Date.now(),
): (EngineDecision & { finishedAt: number }) | null {
	const s = db.select().from(sessions).where(owned(sessions, sessionId)).get();
	if (!s || s.endedAt == null || s.deletedAt != null) return null;
	// Her week has its own engine (src/engine/health/*): no lifting progression to log.
	if (goalOf().goal === "health") return null;
	const entries = db
		.select()
		.from(sessionExercises)
		.where(
			mineAnd(
				sessionExercises,
				eq(sessionExercises.sessionId, sessionId),
				isNull(sessionExercises.deletedAt),
			),
		)
		.orderBy(sessionExercises.position)
		.all()
		.filter((e) => e.progression !== "health");
	const sets = db
		.select()
		.from(setLogs)
		.where(
			mineAnd(
				setLogs,
				eq(setLogs.sessionId, sessionId),
				isNull(setLogs.deletedAt),
				isNotNull(setLogs.completedAt),
			),
		)
		.all()
		.filter((x) => x.setType !== "warmup");
	const library = listExercises();
	const summaries = new Map(library.map((e) => [e.id, e]));
	// Holds and carries go up by time (src/engine/timed.ts); any RIR stored on them is ignored.
	const timedIds = new Set(
		entries
			.filter((e) =>
				isTimedEntry(
					sets.filter((x) => x.sessionExerciseId === e.id),
					summaries.get(e.exerciseId),
					e,
				),
			)
			.map((e) => e.id),
	);
	const held = (entryId: string) =>
		heldOf(sets.filter((x) => x.sessionExerciseId === entryId));
	const lifted = sets.filter(
		(x) =>
			!timedIds.has(x.sessionExerciseId) && !isTimedSet(x) && x.reps != null,
	);
	// Nothing lifted or held (a run-only or empty session): skip the engine reads below.
	if (
		!entries.some((e) =>
			timedIds.has(e.id)
				? held(e.id).length > 0
				: lifted.some((x) => x.sessionExerciseId === e.id),
		)
	)
		return null;
	const states = liftStates();
	const programme = activeProgramme(now);
	const perf = performanceSummary();
	const base = {
		settings: getSettings(),
		exercises: library,
		lastPerformance: perf.lastPerformance,
		recentE1rms: perf.recentE1rms,
		programme,
		liftStates: states,
		goal: "strength" as const,
	};
	const ctxCache = new Map<string | null, ReturnType<typeof ctxFor>>();
	const ctxOf = (routineId: string | null) => {
		let c = ctxCache.get(routineId);
		if (!c) {
			c = ctxFor(base, routineId, now);
			ctxCache.set(routineId, c);
		}
		return c;
	};

	const seen = new Set<string>();
	const out: ExerciseDecision[] = [];
	for (const e of entries) {
		if (seen.has(e.exerciseId)) continue;
		if (timedIds.has(e.id)) {
			// "Plank: 25 s → 30 s": the shortest hold, and next time's seconds per set.
			const secs = held(e.id);
			if (secs.length === 0) continue;
			seen.add(e.exerciseId);
			const { plan, routineId } = nextPlan(
				e.exerciseId,
				programme,
				s.routineId,
				e,
				secs.length,
			);
			const shortest = Math.min(...secs);
			const next = timedTarget({
				exerciseId: e.exerciseId,
				held: secs,
				phase: ctxOf(routineId).phase,
			});
			out.push({
				exerciseId: e.exerciseId,
				did: { kg: null, reps: null, sets: secs.length, seconds: shortest },
				next: {
					mode: "timed",
					kg: null,
					reps: null,
					sets: plan.sets,
					seconds: next.seconds,
					reason: { code: "timed", seconds: next.seconds, shortest },
				},
			});
			continue;
		}
		const done = lifted.filter((x) => x.sessionExerciseId === e.id);
		if (done.length === 0) continue;
		seen.add(e.exerciseId);
		const top = done.reduce((m, x) =>
			(x.weightKg ?? -1) > (m.weightKg ?? -1) ||
			((x.weightKg ?? -1) === (m.weightKg ?? -1) &&
				(x.reps ?? 0) > (m.reps ?? 0))
				? x
				: m,
		);
		const { plan, routineId } = nextPlan(
			e.exerciseId,
			programme,
			s.routineId,
			e,
			done.length,
		);
		const p = prescriptionFor(ctxOf(routineId), e.exerciseId, plan);
		const kgs = p.sets.flatMap((x) => (x.kg == null ? [] : [x.kg]));
		out.push({
			exerciseId: e.exerciseId,
			did: { kg: top.weightKg, reps: top.reps, sets: done.length },
			next: {
				mode: p.mode,
				kg: kgs.length ? Math.max(...kgs) : null,
				reps: p.sets[0]?.reps ?? plan.repMax,
				sets: p.sets.length,
				reason: p.reason,
			},
		});
	}
	if (out.length === 0) return null;

	const engine = engineState({
		now,
		states,
		programme,
		config: activeConfig(),
		infos: exerciseInfos(),
	});
	const week = programme?.weeks.find((w) => w.week === programme.currentWeek);
	const rampWeeks = (programme?.weeks ?? []).filter(
		(w) => w.phase === "ramp_in",
	);
	const rampAt = week ? rampWeeks.findIndex((w) => w.week === week.week) : -1;
	const checkin =
		s.readinessSleep != null &&
		s.readinessSoreness != null &&
		s.readinessStress != null
			? {
					sleep: s.readinessSleep,
					soreness: s.readinessSoreness,
					stress: s.readinessStress,
				}
			: null;
	const checks: EngineChecks = {
		week: week?.week ?? null,
		weeks: programme?.weeks.at(-1)?.week ?? null,
		phase: week?.phase ?? null,
		reactiveDeload: Boolean(week?.reactiveDeload),
		ramp: rampAt >= 0 ? { week: rampAt + 1, of: rampWeeks.length } : null,
		deload: {
			recommend: engine.deload.recommend && !engine.deload.dismissed,
			agreeing: engine.deload.agreeing,
			of: engine.deload.signals.length,
			dismissed: engine.deload.recommend && engine.deload.dismissed,
			signals: engine.deload.signals.filter((x) => x.hit).map((x) => x.code),
			blockedBy: engine.deload.blockedBy,
		},
		plateaus: engine.plateaus.map((x) => x.exerciseId),
		readiness: checkin
			? readinessLevel(
					checkin,
					recentCheckins(s.startedAt, 29).filter((c) => c.at < s.startedAt),
				).level
			: null,
	};
	return { exercises: out, checks, finishedAt: s.endedAt };
}

/**
 * Log the engine's decision for a session that just finished. Only the user's latest finished
 * session is logged: the engine's state now is what it decided after that one, not after an
 * older session synced late in the same batch. Idempotent: a session gets one entry (the first
 * finish), so a re-sent queue or a later edit never adds another.
 */
export function recordDecision(sessionId: string, now = Date.now()): boolean {
	if (latestFinished()?.id !== sessionId) return false;
	const existing = db
		.select({ id: engineDecisions.id })
		.from(engineDecisions)
		.where(mineAnd(engineDecisions, eq(engineDecisions.sessionId, sessionId)))
		.get();
	if (existing) return false;
	const d = buildDecision(sessionId, now);
	if (!d) return false;
	const { finishedAt, ...decision } = d;
	const res = db
		.insert(engineDecisions)
		.values({
			id: crypto.randomUUID(),
			userId: uid(),
			sessionId,
			finishedAt,
			decision,
		})
		.onConflictDoNothing()
		.returning({ id: engineDecisions.id })
		.all();
	return res.length > 0;
}

function namesOf(ids: string[]): Record<string, string> {
	if (ids.length === 0) return {};
	const byId = new Map(listExercises().map((e) => [e.id, e.name]));
	return Object.fromEntries(ids.map((id) => [id, byId.get(id) ?? id]));
}

function toDto(
	d: EngineDecision,
	session: { id: string; title: string },
	finishedAt: number,
	recorded: boolean,
	edited = false,
): EngineDecisionDto {
	return {
		...d,
		sessionId: session.id,
		title: session.title,
		finishedAt,
		names: namesOf([
			...d.exercises.map((e) => e.exerciseId),
			...d.checks.plateaus,
		]),
		recorded,
		edited,
	};
}

/**
 * Sets changed after the session finished (an edit or rating from history). Both times come from
 * the phone's clock; the finish itself stamps sets at the end time, so only later changes count.
 */
function editedAfterFinish(sessionId: string, endedAt: number | null): boolean {
	if (endedAt == null) return false;
	return Boolean(
		db
			.select({ id: setLogs.id })
			.from(setLogs)
			.where(
				mineAnd(
					setLogs,
					eq(setLogs.sessionId, sessionId),
					gt(setLogs.updatedAt, endedAt),
				),
			)
			.get(),
	);
}

/** The latest finished, not deleted session of the current user. */
function latestFinished() {
	return db
		.select({
			id: sessions.id,
			title: sessions.title,
			endedAt: sessions.endedAt,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNotNull(sessions.endedAt),
				isNull(sessions.deletedAt),
			),
		)
		.orderBy(desc(sessions.endedAt))
		.get();
}

/**
 * The decision for one session: the logged one, or, for the latest session only (it may have
 * finished before the log existed), worked out now. Older sessions without a log get null:
 * today's state would not be what the engine decided then.
 */
export function decisionFor(sessionId: string): EngineDecisionDto | null {
	// Her week has no lifting decisions, whatever was logged before she switched goals.
	if (goalOf().goal === "health") return null;
	const s = db
		.select({
			id: sessions.id,
			title: sessions.title,
			endedAt: sessions.endedAt,
		})
		.from(sessions)
		.where(owned(sessions, sessionId))
		.get();
	if (!s) return null;
	const row = db
		.select()
		.from(engineDecisions)
		.where(mineAnd(engineDecisions, eq(engineDecisions.sessionId, sessionId)))
		.get();
	const edited = editedAfterFinish(sessionId, s.endedAt);
	const latest = latestFinished()?.id === sessionId;
	// The log is a snapshot of the finish. Edited since, the latest session's "next time" is
	// worked out again so it matches Today; an older one keeps the snapshot and says so.
	if (row && !(edited && latest))
		return toDto(
			row.decision as EngineDecision,
			s,
			row.finishedAt,
			true,
			edited,
		);
	if (!latest) return null;
	const d = buildDecision(sessionId);
	if (!d) return null;
	const { finishedAt, ...rest } = d;
	return toDto(rest, s, finishedAt, false, edited);
}

/** The latest lifting decision: the newest logged one, or the latest session worked out now. */
function latestDecision(): EngineDecisionDto | null {
	const last = latestFinished();
	if (!last) return null;
	const own = decisionFor(last.id);
	if (own) return own;
	// The latest session had no lifting (a Health & energy session, a run-only day): the newest
	// logged decision still stands.
	const row = db
		.select({ d: engineDecisions, title: sessions.title })
		.from(engineDecisions)
		.innerJoin(sessions, eq(sessions.id, engineDecisions.sessionId))
		.where(
			and(mine(engineDecisions), mine(sessions), isNull(sessions.deletedAt)),
		)
		.orderBy(desc(engineDecisions.finishedAt))
		.get();
	return row
		? toDto(
				row.d.decision as EngineDecision,
				{ id: row.d.sessionId, title: row.title },
				row.d.finishedAt,
				true,
			)
		: null;
}

// --- AI schedule --------------------------------------------------------------------------

/** UTC offset of `tz` at `t`, in ms (local wall clock minus UTC). */
function tzOffset(t: number, tz: string): number {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone: tz,
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
		second: "numeric",
		hourCycle: "h23",
	}).formatToParts(new Date(t));
	const n = (type: string) =>
		Number(parts.find((p) => p.type === type)?.value ?? 0);
	const wall = Date.UTC(
		n("year"),
		n("month") - 1,
		n("day"),
		n("hour"),
		n("minute"),
		n("second"),
	);
	return wall - Math.floor(t / 1000) * 1000;
}

/** A local wall-clock time in `tz` as epoch ms (DST-safe for whole hours like 18:00). */
function zoned(
	y: number,
	m: number,
	d: number,
	hour: number,
	tz: string,
): number {
	const guess = Date.UTC(y, m, d, hour);
	const first = guess - tzOffset(guess, tz);
	return guess - tzOffset(first, tz);
}

function validTz(tz: string): string {
	try {
		new Intl.DateTimeFormat("en-GB", { timeZone: tz });
		return tz;
	} catch {
		return "UTC";
	}
}

/**
 * When the automatic weekly review runs next: Sunday from 18:00 in `tz` (the hourly job in
 * src/server/jobs/index.ts, `maybeScheduledReview`). On a Sunday evening before this week's
 * review exists it is due now (within the hour); otherwise the next Sunday 18:00.
 */
export function nextWeeklyReview(
	now: number,
	tzIn: string,
	doneThisWeek: boolean,
): { at: number; due: boolean } {
	const tz = validTz(tzIn);
	const { weekday, hour } = localTime(now, tz);
	if (weekday === 0 && hour >= 18 && !doneThisWeek)
		return { at: now, due: true };
	const local = new Date(now + tzOffset(now, tz));
	const add = weekday === 0 ? (hour < 18 ? 0 : 7) : 7 - weekday;
	return {
		at: zoned(
			local.getUTCFullYear(),
			local.getUTCMonth(),
			local.getUTCDate() + add,
			18,
			tz,
		),
		due: false,
	};
}

/** The time zone the scheduled review uses: the latest session's (as the job does). */
function reviewTz(): string {
	return (
		db
			.select({ tz: sessions.tz })
			.from(sessions)
			.where(mine(sessions))
			.orderBy(desc(sessions.startedAt))
			.get()?.tz ?? "UTC"
	);
}

// --- status -------------------------------------------------------------------------------

/** Longer than any coach call may take: an unsettled row older than this never finished. */
const CALL_RUNNING_MAX_MS = 10 * 60_000;

/** A reserved call stays "in progress" until it settles (src/server/coach/client.ts). */
function callState(
	c: {
		at: number;
		ok: boolean;
		durationMs: number | null;
		error: string | null;
	},
	now: number,
): "ok" | "running" | "failed" {
	if (c.ok) return "ok";
	return c.durationMs == null &&
		c.error === "in progress" &&
		now - c.at < CALL_RUNNING_MAX_MS
		? "running"
		: "failed";
}

export function adaptStatus(now = Date.now()): AdaptDto {
	const goal = goalOf().goal;
	const settings = coachSettings();
	const enabled = coachEnabled();
	const reviewAvailable = goal !== "health";
	const tz = validTz(reviewTz());
	const weekStart = new Date(weekStartUtc(now)).toISOString().slice(0, 10);
	const scheduledDone = Boolean(
		db
			.select({ id: coachReviews.id })
			.from(coachReviews)
			.where(
				mineAnd(
					coachReviews,
					eq(coachReviews.weekStart, weekStart),
					eq(coachReviews.trigger, "scheduled"),
				),
			)
			.get(),
	);
	const call = db
		.select({
			at: aiCalls.createdAt,
			task: aiCalls.task,
			ok: aiCalls.ok,
			durationMs: aiCalls.durationMs,
			error: aiCalls.error,
		})
		.from(aiCalls)
		.where(mine(aiCalls))
		.orderBy(desc(aiCalls.createdAt))
		.get();
	const review = db
		.select({
			at: coachReviews.createdAt,
			trigger: coachReviews.trigger,
			narrative: coachReviews.narrative,
		})
		.from(coachReviews)
		.where(mine(coachReviews))
		.orderBy(desc(coachReviews.createdAt))
		.get();
	const spend = monthSpend(new Date(now));
	const pendingDrafts = db
		.select({ id: coachDrafts.id })
		.from(coachDrafts)
		.where(mineAnd(coachDrafts, eq(coachDrafts.status, "pending")))
		.all().length;

	let health: AdaptDto["health"] = null;
	if (goal === "health") {
		const last = latestFinished();
		const checkin = db
			.select({ date: dailyCheckins.date })
			.from(dailyCheckins)
			.where(mine(dailyCheckins))
			.orderBy(desc(dailyCheckins.date))
			.get();
		const activity = db
			.select({ at: activities.startedAt })
			.from(activities)
			.where(mine(activities))
			.orderBy(desc(activities.startedAt))
			.get();
		health = {
			lastSessionAt: last?.endedAt ?? null,
			lastCheckinDate: checkin?.date ?? null,
			lastActivityAt: activity?.at ?? null,
		};
	}

	return {
		goal,
		rules: { last: goal === "health" ? null : latestDecision() },
		health,
		ai: {
			enabled,
			keyMissing: !env.OPENROUTER_API_KEY,
			reviewAvailable,
			weeklyReviewAuto: settings.weeklyReviewAuto,
			nextReview:
				enabled && reviewAvailable && settings.weeklyReviewAuto
					? nextWeeklyReview(now, tz, scheduledDone)
					: null,
			tz,
			lastCall: call
				? { at: call.at, task: call.task, state: callState(call, now) }
				: null,
			lastReview: review
				? {
						at: review.at,
						trigger: review.trigger === "scheduled" ? "scheduled" : "manual",
						narrative: review.narrative != null,
					}
				: null,
			spend: {
				costUsd: spend.costUsd,
				capUsd: spend.capUsd,
				calls: spend.calls,
				globalCapReached: spend.globalCapReached,
			},
			pendingDrafts,
		},
	};
}
