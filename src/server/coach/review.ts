// Weekly review: engine facts (always) plus, when the coach is enabled, a short narrative from
// the light model that may only rephrase those facts. On demand for the current week,
// and optionally on Monday morning for the week that just ended.
import { desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	coachReviews,
	personalRecords,
	runs,
	sessions,
} from "#/db/schema/index.ts";
import type { Group } from "#/engine/comeback.ts";
import { e1rmPoints } from "#/engine/progression.ts";
import { readinessScore } from "#/engine/readiness.ts";
import { checkRedFlags, regionCovers } from "#/engine/red-flags.ts";
import { type ReviewFacts, reviewFacts } from "#/engine/review.ts";
import {
	isoOf,
	localDay,
	localHour,
	startOfDay,
	weekOf,
} from "#/engine/run/days.ts";
import { liftTrend, plateauCheck } from "#/engine/trend.ts";
import { tr } from "#/i18n/locale.ts";
import { currentUser, mine, mineAnd, uid } from "../context.ts";
import { activePainFlags, weeklyVolume } from "../engine.ts";
import { coachFixtures } from "../env.ts";
import { goalOf } from "../health.ts";
import { calendarWeek } from "../programme.ts";
import { runReview } from "../run/plan.ts";
import { userTz } from "../run/runs.ts";
import { ungroundedNumbers } from "./agent.ts";
import {
	type ChatFn,
	CoachUnavailable,
	chat,
	coachEnabled,
	coachSettings,
	models,
	openRouterChat,
} from "./client.ts";
import { fixtureChat } from "./fixtures.ts";
import { languageRule } from "./prompt.ts";
import { loadCoachData } from "./tools.ts";

const REVIEW_RULES =
	'You write a strength-first athlete\'s weekly review (lifting, plus running when present) from engine facts. Rephrase the facts plainly, encouragingly and specifically. Use only numbers present in the facts; add none. Never give medical advice. If a focus item is a pain flag or a running pain check, keep its meaning exactly and suggest nothing for that area. Reply with JSON only: {"summary": string (1–2 sentences), "improved": string[], "stalled": string[], "focus": string[] (max 3)}.';

export type Narrative = {
	summary: string;
	improved: string[];
	stalled: string[];
	focus: string[];
};
const narrativeSchema = z.object({
	summary: z.string().max(400),
	improved: z.array(z.string().max(300)).max(6),
	stalled: z.array(z.string().max(300)).max(6),
	focus: z.array(z.string().max(300)).max(4),
});

export type ReviewDto = {
	id: string;
	weekStart: string;
	facts: ReviewFacts;
	narrative: (Narrative & { ungrounded: string[] }) | null;
	model: string | null;
	trigger: "manual" | "scheduled";
	createdAt: number;
	error?: string;
};

/** Facts for the calendar week starting on Monday `week` (a day number), in the user's own days. */
export function weekFacts(week: number, now = Date.now()): ReviewFacts {
	const tz = userTz();
	const start = startOfDay(week, tz);
	const end = startOfDay(week + 7, tz);
	const data = loadCoachData(Math.min(now, end));
	const p = data.programme;
	// Planned vs done is the calendar week's: its lifting days against the plan's workouts. A
	// programme week runs out of step with the calendar once a session shifts, so counting it
	// read four workouts in a week as "3 of 4".
	const cal = p ? calendarWeek(p, week, now) : null;
	const done = db
		.select({ id: sessions.id })
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				gte(sessions.startedAt, start),
				lt(sessions.startedAt, end),
			),
		)
		.all();
	const volume = weeklyVolume(start, end, cal?.targets ?? null, data.infos);
	const lifts = Object.entries(data.states)
		.filter(([, s]) => s.exposures.some((e) => e.at >= start && e.at < end))
		.filter(([id]) => {
			const role = p?.sessions
				.flatMap((s) => s.exercises)
				.find((e) => e.exerciseId === id)?.role;
			return role === "main" || role === "secondary";
		})
		.map(([id, s]) => {
			const pts = e1rmPoints(s);
			const t = liftTrend(pts, end);
			const before = liftTrend(pts, start);
			return {
				exerciseId: id,
				name: data.name(id),
				current: t.current,
				weekChange:
					t.current != null && before.current != null
						? Math.round((t.current - before.current) * 10) / 10
						: null,
				slopePctWk: Math.round(t.slopePctWk * 10) / 10,
				plateau: plateauCheck({
					points: pts,
					now: end,
					deloadAts: s.exposures
						.filter((e) => e.mode === "deload")
						.map((e) => e.at),
					adherence: null,
				}).plateau,
			};
		})
		.map((l) => ({
			...l,
			current: l.current == null ? null : Math.round(l.current * 10) / 10,
		}));
	const prs = db
		.select({
			exerciseId: personalRecords.exerciseId,
			kind: personalRecords.kind,
			value: personalRecords.value,
			reps: personalRecords.reps,
		})
		.from(personalRecords)
		.where(
			mineAnd(
				personalRecords,
				gte(personalRecords.achievedAt, start),
				lt(personalRecords.achievedAt, end),
			),
		)
		.all()
		.map((r) => ({
			name: data.name(r.exerciseId),
			kind: r.kind,
			value: Math.round(r.value * 10) / 10,
			reps: r.reps,
		}));
	const checkins = data.engine.checkins.filter(
		(c) => c.at >= start && c.at < end,
	);
	return reviewFacts(
		{
			weekStart: isoOf(week),
			// Without a programme, every finished session this week counts and none is planned.
			sessionsDone: cal ? cal.done : done.length,
			sessionsPlanned: cal ? cal.planned : 0,
			sessionsOther: cal?.other ?? 0,
			setsDone: cal?.setsDone ?? 0,
			setsPlanned: cal?.setsPlanned ?? 0,
			volume: volume
				.filter((v) => v.target > 0 || v.done > 0)
				.map((v) => ({
					group: v.group as Group,
					done: v.done,
					target: v.target,
				})),
			lifts,
			prs,
			deload: data.engine.deload.dismissed ? null : data.engine.deload,
			nextWeek: cal?.next ?? null,
			readinessAvg: checkins.length
				? Math.round(
						(checkins.reduce((n, c) => n + readinessScore(c), 0) /
							checkins.length) *
							10,
					) / 10
				: null,
			painFlags: activePainFlags(now).map((f) => ({
				region: f.region,
				level: f.level,
			})),
			running: runReview(isoOf(week), now),
		},
		(id, region) => {
			const info = data.infos.get(id);
			return info ? regionCovers(region, info) : true;
		},
	);
}

/**
 * The review prompt carries no chat text, but it does carry names the user can type (custom
 * exercises). Those get the chat's red-flag pre-check, and an active red flag keeps the model
 * out entirely, as in chat: the engine's facts (with the flag first in focus) are the review.
 */
export function reviewNeedsNoModel(facts: ReviewFacts): boolean {
	if (facts.painFlags.some((f) => f.level === "red")) return true;
	const userText = [
		...facts.lifts.map((l) => l.name),
		...facts.prs.map((p) => p.name),
	].join("\n");
	const level = checkRedFlags(userText).level;
	return level === "urgent" || level === "stop";
}

function toDto(r: typeof coachReviews.$inferSelect): ReviewDto {
	return {
		id: r.id,
		weekStart: r.weekStart,
		facts: r.facts as ReviewFacts,
		narrative: r.narrative as ReviewDto["narrative"],
		model: r.model,
		trigger: r.trigger as ReviewDto["trigger"],
		createdAt: r.createdAt,
	};
}

export function latestReview(): ReviewDto | null {
	const r = db
		.select()
		.from(coachReviews)
		.where(mine(coachReviews))
		.orderBy(desc(coachReviews.createdAt))
		.get();
	return r ? toDto(r) : null;
}

export async function createReview(opts: {
	trigger: "manual" | "scheduled";
	/** The week's Monday (a day number); without one, the current week so far. */
	week?: number;
	now?: number;
	transport?: ChatFn;
}): Promise<ReviewDto> {
	const now = opts.now ?? Date.now();
	const facts = weekFacts(opts.week ?? weekOf(localDay(now, userTz())), now);
	let narrative: ReviewDto["narrative"] = null;
	let model: string | null = null;
	let error: string | undefined;
	if ((opts.transport || coachEnabled()) && !reviewNeedsNoModel(facts)) {
		model = models().light;
		try {
			const factsJson = JSON.stringify({
				improved: facts.improved,
				stalled: facts.stalled,
				focus: facts.focus,
				numbers: {
					lifts: facts.lifts,
					volume: facts.volume,
					sessionsDone: facts.sessionsDone,
					sessionsPlanned: facts.sessionsPlanned,
					otherWorkouts: facts.sessionsOther,
					running: facts.running ?? null,
				},
			});
			const res = await chat(
				{
					task: "weekly_review",
					model,
					json: true,
					messages: [
						{
							role: "system",
							// Static rules first (shared cache prefix), the user's language after.
							content: [
								{ type: "text", text: REVIEW_RULES },
								{ type: "text", text: languageRule(currentUser().locale) },
							],
						},
						{ role: "user", content: `Facts: ${factsJson}` },
					],
				},
				opts.transport ?? (coachFixtures ? fixtureChat : openRouterChat),
			);
			const raw = (res.message.content ?? "").replace(
				/^\s*```(?:json)?|```\s*$/g,
				"",
			);
			const parsed = narrativeSchema.parse(JSON.parse(raw));
			const all = [
				parsed.summary,
				...parsed.improved,
				...parsed.stalled,
				...parsed.focus,
			].join("\n");
			narrative = {
				...parsed,
				ungrounded: ungroundedNumbers(all, [factsJson]),
			};
		} catch (err) {
			console.error("[coach] weekly review narrative:", err);
			// A cap or a missing key says so (already in the user's language); anything else is the
			// model's or the network's, and the engine's facts stand on their own.
			error =
				err instanceof CoachUnavailable
					? err.message
					: tr({
							en: "The coach couldn't write this week's summary; the numbers below are the engine's.",
							sv: "Coachen kunde inte skriva veckans sammanfattning; siffrorna nedan kommer från motorn.",
						});
		}
	}
	const row = db
		.insert(coachReviews)
		.values({
			id: crypto.randomUUID(),
			userId: uid(),
			weekStart: facts.weekStart,
			facts,
			narrative,
			model: narrative ? model : null,
			trigger: opts.trigger,
			createdAt: now,
		})
		.returning()
		.get();
	return { ...toDto(row), error };
}

/** The automatic review comes on Monday from this hour, the user's time. */
export const REVIEW_HOUR = 6;

/**
 * Whether the automatic review of the week starting on `week` has nothing to add: one was made
 * after everything trained that week was in (by hand or automatically), or training only
 * started later. What counts is when a workout or run was finished and when it reached the
 * server, whichever came last: a review can't hold a run that synced after it.
 */
export function weekReviewed(week: number, tz: string): boolean {
	const start = startOfDay(week, tz);
	const end = startOfDay(week + 7, tz);
	const lifted = db
		.select({
			at: sessions.startedAt,
			inAt: sql<number>`max(${sessions.endedAt}, ${sessions.createdAt})`,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				lt(sessions.startedAt, end),
			),
		)
		.all();
	const ran = db
		.select({
			at: runs.startedAt,
			inAt: sql<number>`max(${runs.startedAt} + ${runs.durationS} * 1000, ${runs.createdAt})`,
		})
		.from(runs)
		.where(mineAnd(runs, isNull(runs.deletedAt), lt(runs.startedAt, end)))
		.all();
	const done = [...lifted, ...ran];
	if (done.length === 0) return true;
	const review = db
		.select({ at: coachReviews.createdAt })
		.from(coachReviews)
		.where(mineAnd(coachReviews, eq(coachReviews.weekStart, isoOf(week))))
		.orderBy(desc(coachReviews.createdAt))
		.get();
	if (!review) return false;
	// Made once the week was over: that was its one automatic review.
	if (review.at >= end) return true;
	return done.every((d) => d.at < start || d.inAt <= review.at);
}

/**
 * When the automatic review runs next: Monday from 06:00 in `tz`, for the week that just ended.
 * Until that week is `reviewed` it stays due, so a morning the server was down is made up for
 * at the next hourly run (src/server/jobs/index.ts).
 */
export function nextWeeklyReview(
	now: number,
	tz: string,
	reviewed: boolean,
): { at: number; due: boolean } {
	const monday = weekOf(localDay(now, tz));
	const at = localHour(reviewed ? monday + 7 : monday, REVIEW_HOUR, tz);
	return now >= at ? { at: now, due: true } : { at, due: false };
}

/** The week the next automatic review covers has been reviewed already, as of `now`. */
export const lastWeekReviewed = (now: number, tz: string) =>
	weekReviewed(weekOf(localDay(now, tz)) - 7, tz);

/**
 * For the current user (the job runs it per user): last week's review, once, when they turned it
 * on and the coach is available.
 */
export async function maybeScheduledReview(
	now = Date.now(),
	transport?: ChatFn,
): Promise<boolean> {
	if (!coachEnabled() || !coachSettings().weeklyReviewAuto) return false;
	// The weekly review reads lifting numbers; the Health & energy week has its own Today view.
	if (goalOf().goal === "health") return false;
	const tz = userTz();
	if (!nextWeeklyReview(now, tz, lastWeekReviewed(now, tz)).due) return false;
	const week = weekOf(localDay(now, tz)) - 7;
	await createReview({ trigger: "scheduled", week, now, transport });
	return true;
}
