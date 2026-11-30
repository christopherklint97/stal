// Weekly review: engine facts (always) plus, when the coach is enabled, a short narrative from
// the light model that may only rephrase those facts. On demand, and optionally Sunday evening.
import { and, desc, eq, gte, isNotNull, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import { coachReviews, personalRecords, sessions } from "#/db/schema/index.ts";
import type { Group } from "#/engine/comeback.ts";
import { e1rmPoints } from "#/engine/progression.ts";
import { readinessScore } from "#/engine/readiness.ts";
import { checkRedFlags, regionCovers } from "#/engine/red-flags.ts";
import { type ReviewFacts, reviewFacts } from "#/engine/review.ts";
import { liftTrend, plateauCheck, projectE1rm } from "#/engine/trend.ts";
import { activePainFlags, weeklyVolume } from "../engine.ts";
import { coachFixtures } from "../env.ts";
import { runReview } from "../run/plan.ts";
import { ungroundedNumbers } from "./agent.ts";
import {
	type ChatFn,
	chat,
	coachEnabled,
	coachSettings,
	models,
	openRouterChat,
} from "./client.ts";
import { fixtureChat } from "./fixtures.ts";
import { loadCoachData, weekStartUtc } from "./tools.ts";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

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

/** Facts for the week starting `start` (Monday 00:00 UTC). */
export function weekFacts(start: number, now = Date.now()): ReviewFacts {
	const end = start + WEEK;
	const data = loadCoachData(Math.min(now, end));
	const p = data.programme;
	const planned = p?.sessions.filter((s) => s.week === p.currentWeek) ?? [];
	const prog = p?.progress.find((w) => w.week === p.currentWeek);
	const done = db
		.select({ id: sessions.id })
		.from(sessions)
		.where(
			and(
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				gte(sessions.startedAt, start),
				lt(sessions.startedAt, end),
			),
		)
		.all();
	const volume = weeklyVolume(start, end, p?.targets ?? null, data.infos);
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
			const t = liftTrend(pts, end, 6);
			const before = liftTrend(pts, start, 6);
			return {
				exerciseId: id,
				name: data.name(id),
				current: t.current,
				weekChange:
					t.current != null && before.current != null
						? Math.round((t.current - before.current) * 10) / 10
						: null,
				slopePctWk: Math.round(t.slopePctWk * 10) / 10,
				projected4w:
					projectE1rm(t, 4) == null
						? null
						: Math.round((projectE1rm(t, 4) ?? 0) * 2) / 2,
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
		})
		.from(personalRecords)
		.where(
			and(
				gte(personalRecords.achievedAt, start),
				lt(personalRecords.achievedAt, end),
			),
		)
		.all()
		.map((r) => ({
			name: data.name(r.exerciseId),
			kind: r.kind,
			value: Math.round(r.value * 10) / 10,
		}));
	const checkins = data.engine.checkins.filter(
		(c) => c.at >= start && c.at < end,
	);
	const next = p?.weeks.find(
		(w) =>
			w.week ===
			(p.currentWeek ?? 0) + (planned.every((s) => s.doneSessionId) ? 1 : 0),
	);
	return reviewFacts(
		{
			weekStart: new Date(start).toISOString().slice(0, 10),
			// Planned-vs-done comes from the programme week (the same numbers the programme page
			// shows); without a programme, every finished session this week counts.
			sessionsDone: prog ? prog.doneSessions : done.length,
			sessionsPlanned: prog ? prog.plannedSessions : planned.length,
			setsDone: prog?.doneSets ?? 0,
			setsPlanned: prog?.plannedSets ?? 0,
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
			nextWeek: next ? { week: next.week, phase: next.phase } : null,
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
			running: runReview(new Date(start).toISOString().slice(0, 10), now),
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
		.orderBy(desc(coachReviews.createdAt))
		.get();
	return r ? toDto(r) : null;
}

export async function createReview(opts: {
	trigger: "manual" | "scheduled";
	now?: number;
	transport?: ChatFn;
}): Promise<ReviewDto> {
	const now = opts.now ?? Date.now();
	// Sunday evening and on demand both review the current week (Monday → now).
	const start = weekStartUtc(now);
	const facts = weekFacts(start, now);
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
							content:
								'You write a strength-first athlete\'s weekly review (lifting, plus running when present) from engine facts. Rephrase the facts in plain, encouraging, specific English. Use only numbers present in the facts; add none. Never give medical advice. If a focus item is a pain flag or a running pain check, keep it as written and suggest nothing for that area. Reply with JSON only: {"summary": string (1–2 sentences), "improved": string[], "stalled": string[], "focus": string[] (max 3)}.',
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
			error = (err as Error).message.slice(0, 200);
		}
	}
	const row = db
		.insert(coachReviews)
		.values({
			id: crypto.randomUUID(),
			weekStart: facts.weekStart,
			facts,
			narrative,
			model: narrative ? model : null,
			trigger: opts.trigger,
		})
		.returning()
		.get();
	return { ...toDto(row), error };
}

/** Local hour and weekday in a time zone. */
function localTime(now: number, tz: string): { weekday: number; hour: number } {
	try {
		const parts = new Intl.DateTimeFormat("en-GB", {
			timeZone: tz,
			weekday: "short",
			hour: "numeric",
			hourCycle: "h23",
		}).formatToParts(new Date(now));
		const wd = parts.find((p) => p.type === "weekday")?.value ?? "";
		return {
			weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd),
			hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0),
		};
	} catch {
		const d = new Date(now);
		return { weekday: d.getUTCDay(), hour: d.getUTCHours() };
	}
}

/** Sunday from 18:00 in the owner's time zone (from the latest session), once per week. */
export async function maybeScheduledReview(now = Date.now()): Promise<boolean> {
	if (!coachSettings().weeklyReviewAuto) return false;
	const tz =
		db
			.select({ tz: sessions.tz })
			.from(sessions)
			.orderBy(desc(sessions.startedAt))
			.get()?.tz ?? "UTC";
	const { weekday, hour } = localTime(now, tz);
	if (weekday !== 0 || hour < 18) return false;
	const weekStart = new Date(weekStartUtc(now)).toISOString().slice(0, 10);
	const done = db
		.select({ id: coachReviews.id })
		.from(coachReviews)
		.where(
			and(
				eq(coachReviews.weekStart, weekStart),
				eq(coachReviews.trigger, "scheduled"),
			),
		)
		.get();
	if (done) return false;
	await createReview({ trigger: "scheduled", now });
	return true;
}
