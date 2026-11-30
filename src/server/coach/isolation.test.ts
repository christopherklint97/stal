// Two accounts, one database: every coach tool, run as user A, sees only A's data. B gets the
// same kinds of rows with values A never has, so any leak shows up in the tool results.
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	coachDrafts,
	healthMetrics,
	painFlags,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import type { RunningDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "../api.ts";
import { uid } from "../context.ts";
import { env } from "../env.ts";
import { ensureExercises } from "../exercise-seed.ts";
import { createProgramme } from "../programme.ts";
import { createRunPlan, runningState } from "../run/plan.ts";
import { createManualRun, saveCheckin } from "../run/runs.ts";
import {
	archiveConversation,
	conversationDrafts,
	getConversation,
	listConversations,
	sendMessage,
} from "./agent.ts";
import {
	type ChatFn,
	type ChatRequest,
	CoachUnavailable,
	chat,
	monthSpend,
	requestCostEstimate,
	saveCoachSettings,
	withPromptCache,
} from "./client.ts";
import { loadCoachData, runTool, TOOLS } from "./tools.ts";

const DAY = 86_400_000;
const SQUAT = "Barbell_Squat";
const now = Date.now();
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

const a = createTestUser("iso-a");
const b = createTestUser("iso-b");

type Seed = {
	title: string;
	kg: number;
	daysPerWeek: number;
	avgHr: number;
	cadence: number;
	painArea: "knee" | "foot_ankle";
	restingHr: number;
	flagRegion: "hip" | "elbow";
	goal: "5k" | "marathon";
};

/** One user's training: sessions with sets, a programme, runs with check-ins, a run plan,
 * health metrics and a pain flag. Returns the ids of the rows it made. */
function seed(s: Seed): string[] {
	const ids: string[] = [];
	createProgramme({
		daysPerWeek: s.daysPerWeek,
		rampWeeks: 2,
		monthsOff: 3,
		startDate: iso(now - 14 * DAY),
		baselines: {},
	});
	for (let i = 1; i <= 3; i++) {
		const at = now - i * 3 * DAY;
		const sid = crypto.randomUUID();
		const eid = crypto.randomUUID();
		ids.push(sid, eid);
		db.insert(sessions)
			.values({
				id: sid,
				userId: uid(),
				title: s.title,
				startedAt: at,
				endedAt: at + 3600_000,
				tz: "Europe/Stockholm",
				updatedAt: at,
				readinessSleep: 3,
				readinessSoreness: 2,
				readinessStress: 2,
				muscleFeedback: { quads: { soreness: 1, pump: 2 } },
			})
			.run();
		db.insert(sessionExercises)
			.values({
				id: eid,
				userId: uid(),
				sessionId: sid,
				exerciseId: SQUAT,
				position: 0,
				targetSets: 3,
				targetRepMin: 5,
				targetRepMax: 5,
				targetRir: 2,
				progression: "rpe",
				updatedAt: at,
			})
			.run();
		for (let k = 0; k < 3; k++)
			db.insert(setLogs)
				.values({
					id: crypto.randomUUID(),
					userId: uid(),
					sessionId: sid,
					sessionExerciseId: eid,
					exerciseId: SQUAT,
					position: k,
					setType: "working",
					weightKg: s.kg,
					reps: 5,
					rir: 2,
					targetReps: 5,
					targetWeightKg: s.kg,
					completedAt: at + k * 60_000,
					updatedAt: at,
				})
				.run();
	}
	for (let i = 1; i <= 3; i++) {
		const r = createManualRun({
			date: `${iso(now - i * 2 * DAY)}T07:00`,
			tz: "Europe/Stockholm",
			distanceKm: 3,
			durationMin: 20,
			avgHr: s.avgHr,
			avgCadence: s.cadence,
			rpe: 4,
			plannedKey: null,
			title: s.title,
			notes: s.title,
		});
		ids.push(r.id);
		saveCheckin(r.id, {
			kind: "after_run",
			score: 1,
			area: s.painArea,
			limp: false,
			swelling: false,
			note: s.title,
		});
	}
	const plan = createRunPlan({
		goal: s.goal,
		startDate: iso(now - 7 * DAY),
		raceDate: null,
		startPhase: "walk_run",
		startStep: 0,
		painBaseline: 0,
		hrMax: null,
		runWeekdays: [],
		ready: true,
	});
	ids.push(plan.id);
	for (let d = 1; d <= 3; d++)
		db.insert(healthMetrics)
			.values({
				userId: uid(),
				date: iso(now - d * DAY),
				kind: "resting_hr",
				value: s.restingHr,
				source: "garmin_api",
			})
			.run();
	const flagId = crypto.randomUUID();
	ids.push(flagId);
	db.insert(painFlags)
		.values({
			id: flagId,
			userId: uid(),
			region: s.flagRegion,
			level: "amber",
			rule: "test",
			note: s.title,
			createdAt: now - DAY,
			expiresAt: now + 5 * DAY,
		})
		.run();
	return ids;
}

const A: Seed = {
	title: "A-session",
	kg: 100,
	daysPerWeek: 4,
	avgHr: 141,
	cadence: 170,
	painArea: "knee",
	restingHr: 51,
	flagRegion: "hip",
	goal: "5k",
};
const B: Seed = {
	title: "B-ONLY-SECRET",
	kg: 222.5,
	daysPerWeek: 6,
	avgHr: 199,
	cadence: 211,
	painArea: "foot_ankle",
	restingHr: 77.7,
	flagRegion: "elbow",
	goal: "marathon",
};
let bIds: string[] = [];

beforeAll(async () => {
	await ensureExercises(db);
	asUser(a, () => seed(A));
	bIds = asUser(b, () => seed(B));
});

/** Arguments for every tool; a new tool without an entry here fails the test. */
function argsFor(name: string, week: RunningDto["week"]): unknown {
	const planned = week?.runs.find((r) => r.status === "planned");
	const args: Record<string, unknown> = {
		get_overview: {},
		get_training_history: { weeks: 12 },
		get_lift_trends: {},
		get_plan: { weeks: 4 },
		get_weekly_volume: { weeksAgo: 0 },
		get_checkins: { days: 56 },
		search_exercises: { query: "squat" },
		propose_new_routine: {
			name: "A routine",
			exercises: [
				{ exerciseId: SQUAT, sets: 3, repMin: 5, repMax: 8, targetRir: 2 },
			],
			rationale: "test",
		},
		propose_exercise_change: {
			exerciseId: SQUAT,
			changes: { repMin: 4, repMax: 6 },
			rationale: "test",
		},
		propose_swap: {
			fromExerciseId: SQUAT,
			toExerciseId: "Front_Barbell_Squat",
			rationale: "test",
		},
		get_run_plan: {},
		get_run_history: { weeks: 12 },
		get_pain_trend: { days: 56 },
		get_health_metrics: { days: 28 },
		propose_move_run: {
			key: planned?.key ?? "none",
			toDate: iso(now + DAY),
			rationale: "test",
		},
		propose_run_goal: { goal: "10k", raceDate: null, rationale: "test" },
		propose_run_type: {
			key: planned?.key ?? "none",
			type: "easy",
			rationale: "test",
		},
		propose_days_per_week: { days: 3, rationale: "test" },
	};
	if (!(name in args)) throw new Error(`no test arguments for tool ${name}`);
	return args[name];
}

describe("coach tools with two users", () => {
	test("every tool, run as A, returns none of B's rows", () =>
		asUser(a, () => {
			saveCoachSettings({ monthlyCapUsd: 5 });
			const data = loadCoachData(now);
			const week = runningState(now).week;
			const out: Record<string, string> = {};
			for (const name of Object.keys(TOOLS))
				out[name] = JSON.stringify(
					runTool(name, JSON.stringify(argsFor(name, week)), {
						data,
						conversationId: null,
					}),
				);
			const all = Object.values(out).join("\n");
			// A's own data is there, so the tools did read something.
			expect(out.get_training_history).toContain("A-session");
			expect(out.get_training_history).toContain("100 kg");
			expect(out.get_run_history).toContain('"avgHr":141');
			expect(out.get_pain_trend).toContain('"area":"knee"');
			expect(out.get_health_metrics).toContain('"value":51');
			expect(out.get_run_plan).toContain('"goal":"5k"');
			expect(out.get_overview).toContain('"region":"hip"');
			expect(out.get_overview).toContain('"daysPerWeek":4');
			// None of B's.
			for (const [name, text] of Object.entries(out)) {
				const leaks = [
					"B-ONLY-SECRET",
					"222.5",
					'"avgHr":199',
					'"cadenceSpm":211',
					'"area":"foot_ankle"',
					"77.7",
					'"region":"elbow"',
					'"goal":"marathon"',
					'"daysPerWeek":6',
					...bIds,
				].filter((x) => text.includes(x));
				expect([name, leaks]).toEqual([name, []]);
			}
			// Drafts the coach proposed are A's.
			const draftIds = [...all.matchAll(/"draftId":"([^"]+)"/g)].map(
				(m) => m[1],
			);
			expect(draftIds.length).toBeGreaterThan(0);
			for (const id of draftIds) {
				const d = db
					.select({ userId: coachDrafts.userId })
					.from(coachDrafts)
					.where(eq(coachDrafts.id, id))
					.get();
				expect(d?.userId).toBe(a.id);
			}
		}));

	test("coach settings and spend are per user", () => {
		asUser(a, () => saveCoachSettings({ monthlyCapUsd: 3 }));
		asUser(b, () => saveCoachSettings({ monthlyCapUsd: 1 }));
		expect(asUser(a, () => monthSpend().capUsd)).toBe(3);
		expect(asUser(b, () => monthSpend().capUsd)).toBe(1);
		// A user's cap can't go over the global one.
		const clamped = asUser(a, () =>
			saveCoachSettings({
				monthlyCapUsd: env.COACH_GLOBAL_MONTHLY_CAP_USD + 50,
			}),
		);
		expect(clamped.monthlyCapUsd).toBe(env.COACH_GLOBAL_MONTHLY_CAP_USD);
	});
});

describe("spend caps", () => {
	const req: ChatRequest = {
		task: "test",
		model: "anthropic/claude-haiku-5.5",
		messages: [{ role: "user", content: "hello" }],
	};
	const ok: ChatFn = async () => ({
		message: { content: "ok" },
		usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.01 },
	});
	const refused = (p: Promise<unknown>) =>
		expect(p).rejects.toMatchObject({ reason: "cap_reached" });

	test("the user's own cap blocks only that user", async () => {
		await asUser(a, async () => {
			saveCoachSettings({ monthlyCapUsd: 0 });
			await refused(chat(req, ok));
		});
		await asUser(b, async () => {
			saveCoachSettings({ monthlyCapUsd: 1 });
			await expect(chat(req, ok)).resolves.toMatchObject({
				message: { content: "ok" },
			});
			// B's spend is B's alone.
			expect(monthSpend()).toMatchObject({ calls: 1, costUsd: 0.01 });
		});
		await asUser(a, async () => {
			expect(monthSpend()).toMatchObject({ calls: 0, costUsd: 0 });
			saveCoachSettings({ monthlyCapUsd: 1 });
		});
	});

	test("the global cap blocks everyone, under their own caps too", async () => {
		const global = env.COACH_GLOBAL_MONTHLY_CAP_USD;
		const mutable = env as { COACH_GLOBAL_MONTHLY_CAP_USD: number };
		// A spends; the global cap is then set just above everything spent so far.
		await asUser(a, () => chat(req, ok));
		const spentA = asUser(a, () => monthSpend().costUsd);
		const spentB = asUser(b, () => monthSpend().costUsd);
		mutable.COACH_GLOBAL_MONTHLY_CAP_USD =
			spentA + spentB + requestCostEstimate(req) / 2;
		try {
			for (const user of [a, b])
				await asUser(user, async () => {
					// Their own cap (clamped to the global one) still has room.
					expect(monthSpend().costUsd).toBeLessThan(monthSpend().capUsd);
					await expect(chat(req, ok)).rejects.toBeInstanceOf(CoachUnavailable);
					await refused(chat(req, ok));
				});
			mutable.COACH_GLOBAL_MONTHLY_CAP_USD = spentA + spentB;
			// Only a flag says so; never the other users' numbers.
			const seen = asUser(b, () => monthSpend());
			expect(seen.globalCapReached).toBe(true);
			expect(seen.costUsd).toBe(spentB);
		} finally {
			mutable.COACH_GLOBAL_MONTHLY_CAP_USD = global;
		}
		expect(asUser(b, () => monthSpend().globalCapReached)).toBe(false);
	});
});

describe("conversations and language", () => {
	const reply =
		(text: string): ChatFn =>
		async () => ({
			message: { content: text },
			usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
		});
	const sv = createTestUser("iso-sv", "member", "sv");

	test("another user's conversation is a plain 404, like a missing one", async () => {
		const mine = await asUser(a, () =>
			sendMessage({ text: "How is my squat?", transport: reply("Fine.") }),
		);
		const missing = crypto.randomUUID();
		for (const path of [
			`/api/coach/conversations/${mine.conversationId}`,
			`/api/coach/conversations/${missing}`,
		]) {
			const res = await handleApi(
				new Request(`http://127.0.0.1:3290${path}`, { headers: headersFor(b) }),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "not found" });
		}
		await asUser(b, async () => {
			expect(() => getConversation(mine.conversationId)).toThrow("not found");
			expect(() => archiveConversation(mine.conversationId)).toThrow(
				"not found",
			);
			expect(listConversations().map((c) => c.id)).not.toContain(
				mine.conversationId,
			);
			expect(conversationDrafts(mine.conversationId)).toEqual([]);
			await expect(
				sendMessage({
					conversationId: mine.conversationId,
					text: "hi",
					transport: reply("x"),
				}),
			).rejects.toThrow("conversation not found");
		});
		// Still A's, untouched.
		const still = asUser(a, () => getConversation(mine.conversationId));
		expect(still.messages.map((m) => m.content)).toEqual([
			"How is my squat?",
			"Fine.",
		]);
	});

	test("the coach answers in the user's language; the cached prefix is the same for everyone", async () => {
		const seen: ChatRequest[] = [];
		const record: ChatFn = async (req) => {
			seen.push(structuredClone(req));
			return reply("ok")(req);
		};
		await asUser(a, () => sendMessage({ text: "hello", transport: record }));
		await asUser(sv, () => sendMessage({ text: "hej", transport: record }));
		const [en, svReq] = seen.map((r) =>
			withPromptCache("anthropic/claude-sonnet-5.5", r.messages),
		);
		const parts = (m: (typeof en)[number]) =>
			m.content as { text: string; cache_control?: unknown }[];
		// Part one (static rules) carries the breakpoint and is identical for both users.
		expect(parts(en[0])[0].cache_control).toEqual({ type: "ephemeral" });
		expect(parts(en[0])[0].text).toBe(parts(svReq[0])[0].text);
		expect(parts(en[0])[1].cache_control).toBeUndefined();
		// Personal context and language come after it.
		expect(parts(en[0])[1].text).toContain("reply in English");
		expect(parts(svReq[0])[1].text).toContain("reply in Swedish");
		expect(parts(en[0])[0].text).not.toMatch(/Today:|Programme:|Swedish/);
	});

	test("fixed coach texts follow the user's language", async () => {
		await asUser(sv, async () => {
			saveCoachSettings({ monthlyCapUsd: 0 });
			const err = await chat(
				{ task: "t", model: "m", messages: [{ role: "user", content: "x" }] },
				reply("x"),
			).catch((e) => e);
			expect(err).toBeInstanceOf(CoachUnavailable);
			expect(err.message).toContain("coachbudget");
		});
	});
});
