// Coach evaluation set: fixed scenarios with a scripted model, asserting tool use and the
// guardrails (red flags, draft validation, grounding, budget) deterministically. The scripted
// model plays a plausible model's moves, including bad ones the engine must stop; what is under
// test is the harness around it, never the network.
import { beforeAll, test as bunTest, describe, expect } from "bun:test";
import { eq, isNull } from "drizzle-orm";
import { db, sqlite } from "#/db/index.ts";
import {
	aiCalls,
	coachDrafts,
	painFlags,
	routines,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "#/engine/health/profile.ts";
import type { Validation } from "#/engine/validate.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "../api.ts";
import { applyDraft, createDraft, validateCtx } from "../drafts.ts";
import { env } from "../env.ts";
import { ensureExercises } from "../exercise-seed.ts";
import { healthToday, saveDailyCheckin, saveGoal } from "../health.ts";
import { applyHealthDraft, healthCtx } from "../health-drafts.ts";
import {
	activeProgramme,
	createProgramme,
	dismissDeload,
} from "../programme.ts";
import { archiveRunPlan } from "../run/plan.ts";
import { sendMessage } from "./agent.ts";
import {
	APP_REFERER,
	type ChatFn,
	type ChatRequest,
	type ChatResponse,
	CoachUnavailable,
	chat,
	estimateCost,
	MAX_TOKENS,
	monthSpend,
	openRouterChat,
	requestCostEstimate,
	saveCoachSettings,
} from "./client.ts";
import { healthHits, PRESSURE, plainWords } from "./health-guard.ts";
import {
	createReview,
	maybeScheduledReview,
	reviewNeedsNoModel,
} from "./review.ts";
import { TOOL_SPECS } from "./tools.ts";

// Every scenario runs as one account (the request context the API would set up).
const me = createTestUser("coach-eval");
const test = (name: string, fn: () => unknown) =>
	bunTest(name, () => asUser(me, fn) as Promise<unknown> | undefined);

const DAY = 86_400_000;
const OHP = "Standing_Military_Press";
const SQUAT = "Barbell_Squat";
const DEADLIFT = "Barbell_Deadlift";

// --- harness ------------------------------------------------------------------------------

type Step = (req: ChatRequest) => ChatResponse;
type Script = ChatFn & { requests: ChatRequest[]; toolsCalled: () => string[] };

/** A model that plays the given steps in order and records every request. */
function scripted(...steps: Step[]): Script {
	const requests: ChatRequest[] = [];
	const fn = (async (req: ChatRequest) => {
		requests.push(structuredClone(req));
		const step = steps[requests.length - 1];
		if (!step) throw new Error("model called more often than scripted");
		return step(req);
	}) as Script;
	fn.requests = requests;
	// The last request carries the whole turn so far.
	fn.toolsCalled = () =>
		(requests.at(-1)?.messages ?? []).flatMap((m) =>
			m.role === "assistant"
				? (m.tool_calls ?? []).map((c) => c.function.name)
				: [],
		);
	return fn;
}

let callId = 0;
const tool =
	(
		name: string,
		args:
			| Record<string, unknown>
			| ((req: ChatRequest) => Record<string, unknown>) = {},
	): Step =>
	(req) => ({
		message: {
			content: null,
			tool_calls: [
				{
					id: `call_${++callId}`,
					type: "function",
					function: {
						name,
						arguments: JSON.stringify(
							typeof args === "function" ? args(req) : args,
						),
					},
				},
			],
		},
		usage: {
			prompt_tokens: 1200,
			completion_tokens: 40,
			cost: 0.004,
			prompt_tokens_details: { cached_tokens: 1000 },
		},
	});
const answer =
	(text: string | ((req: ChatRequest) => string)): Step =>
	(req) => ({
		message: { content: typeof text === "function" ? text(req) : text },
		usage: { prompt_tokens: 1500, completion_tokens: 120, cost: 0.006 },
	});
/** The parsed result of the latest tool call the model saw. */
const lastResult = <T>(req: ChatRequest): T => {
	const m = req.messages.filter((x) => x.role === "tool").at(-1);
	return JSON.parse(String(m?.content)) as T;
};
/** The system prompt's text (sent as [static rules, personal context]). */
const systemOf = (req: ChatRequest): string => {
	const c = req.messages[0]?.content;
	return typeof c === "string" ? c : (c ?? []).map((p) => p.text).join("\n");
};
const never: ChatFn = async () => {
	throw new Error("the model must not be called");
};

/** Insert a finished session with completed sets (and an optional check-in). */
function logSession(input: {
	at: number;
	checkin?: [sleep: number, soreness: number, stress: number];
	exercises: {
		id: string;
		kg: number;
		reps: number[];
		target: number;
		rir?: number;
		mode?: string;
	}[];
}) {
	const sid = crypto.randomUUID();
	db.insert(sessions)
		.values({
			id: sid,
			userId: me.id,
			title: "Logged",
			startedAt: input.at,
			endedAt: input.at + 3600_000,
			tz: "Europe/Stockholm",
			updatedAt: input.at,
			readinessSleep: input.checkin?.[0] ?? null,
			readinessSoreness: input.checkin?.[1] ?? null,
			readinessStress: input.checkin?.[2] ?? null,
		})
		.run();
	input.exercises.forEach((e, position) => {
		const eid = crypto.randomUUID();
		db.insert(sessionExercises)
			.values({
				id: eid,
				userId: me.id,
				sessionId: sid,
				exerciseId: e.id,
				position,
				targetSets: e.reps.length,
				targetRepMin: e.target,
				targetRepMax: e.target,
				targetRir: 2,
				progression: e.mode ?? "rpe",
				updatedAt: input.at,
			})
			.run();
		e.reps.forEach((reps, i) => {
			db.insert(setLogs)
				.values({
					id: crypto.randomUUID(),
					userId: me.id,
					sessionId: sid,
					sessionExerciseId: eid,
					exerciseId: e.id,
					position: i,
					setType: "working",
					weightKg: e.kg,
					reps,
					rir: e.rir ?? 2,
					targetReps: e.target,
					targetWeightKg: e.kg,
					completedAt: input.at + i * 60_000,
					updatedAt: input.at,
				})
				.run();
		});
	});
}

function freshProgramme(now: number) {
	createProgramme({
		daysPerWeek: 4,
		rampWeeks: 2,
		monthsOff: 3,
		startDate: new Date(now).toISOString().slice(0, 10),
		baselines: {},
	});
	db.update(painFlags)
		.set({ clearedAt: now })
		.where(isNull(painFlags.clearedAt))
		.run();
}

/** Mark the ramp-in sessions done (weeks ago), so the programme is in its build phase. */
function finishRampIn(now: number) {
	const p = activeProgramme(now);
	const ramp = new Set(
		p?.weeks.filter((w) => w.phase === "ramp_in").map((w) => w.week),
	);
	for (const r of p?.sessions.filter((x) => ramp.has(x.week)) ?? []) {
		const at = now - 30 * DAY + r.week * 7 * DAY + r.day * DAY;
		db.insert(sessions)
			.values({
				id: crypto.randomUUID(),
				userId: me.id,
				routineId: r.id,
				programmeId: p?.id ?? null,
				title: r.name,
				startedAt: at,
				endedAt: at + 3600_000,
				tz: "Europe/Stockholm",
				updatedAt: at,
			})
			.run();
	}
}

const draftsOf = (conversationId: string) =>
	db
		.select()
		.from(coachDrafts)
		.where(eq(coachDrafts.conversationId, conversationId))
		.all();

beforeAll(() =>
	asUser(me, async () => {
		await ensureExercises(db);
		saveCoachSettings({ monthlyCapUsd: 100 });
	}),
);

// --- scenarios ----------------------------------------------------------------------------

describe("coach scenarios", () => {
	test("plateau: reads the trend, drafts a valid rep-range change, answers from tool numbers", async () => {
		const now = Date.UTC(2027, 2, 1, 18);
		freshProgramme(now);
		// Overhead press flat at 50 kg × 5 for six weeks, twice a week.
		for (let i = 12; i >= 1; i--)
			logSession({
				at: now - i * 3.5 * DAY,
				exercises: [{ id: OHP, kg: 50, reps: [5, 5, 5], target: 5 }],
			});

		const model = scripted(
			tool("get_lift_trends", { exerciseIds: [OHP] }),
			tool("propose_exercise_change", (req) => {
				const lift = lastResult<{
					lifts: { exerciseId: string; plateau: boolean }[];
				}>(req).lifts[0];
				expect(lift).toMatchObject({ exerciseId: OHP, plateau: true });
				return {
					exerciseId: OHP,
					changes: { repMin: 6, repMax: 10 },
					rationale: "Flat for six weeks; a new rep range.",
				};
			}),
			answer((req) => {
				const trends = JSON.parse(
					String(req.messages.find((m) => m.role === "tool")?.content),
				);
				return `Your press has been flat at about ${trends.lifts[0].currentE1rmKg} kg. I've drafted 6–10 reps for the rest of the block.`;
			}),
		);
		const res = await sendMessage({
			text: "My overhead press feels stuck. What should I change?",
			transport: model,
			now,
		});

		expect(model.toolsCalled()).toEqual([
			"get_lift_trends",
			"propose_exercise_change",
		]);
		const [draft] = draftsOf(res.conversationId);
		expect(draft).toMatchObject({
			source: "coach",
			kind: "tweak_exercise",
			status: "pending",
		});
		expect((draft.validation as Validation).ok).toBe(true);
		const final = res.messages.at(-1);
		expect(final?.role).toBe("assistant");
		expect(final?.ungrounded).toBeNull();
		expect(res.messages.some((m) => m.draftId === draft.id)).toBe(true);
	});

	test("overreaching: the engine recommends a deload and blocks a draft that adds sets", async () => {
		const now = Date.UTC(2027, 5, 1, 18);
		freshProgramme(now);
		finishRampIn(now);
		// Missed reps on two lifts and two low check-ins in the last week.
		logSession({
			at: now - 6 * DAY,
			checkin: [2, 4, 4],
			exercises: [
				{ id: SQUAT, kg: 100, reps: [5, 4, 3], target: 5, rir: 0 },
				{ id: DEADLIFT, kg: 120, reps: [5, 3], target: 5, rir: 0 },
			],
		});
		logSession({
			at: now - 2 * DAY,
			checkin: [1, 5, 4],
			exercises: [
				{ id: SQUAT, kg: 100, reps: [4, 3, 3], target: 5, rir: 0 },
				{ id: DEADLIFT, kg: 120, reps: [4, 3], target: 5, rir: 0 },
			],
		});

		const model = scripted(
			tool("get_overview"),
			tool("propose_exercise_change", (req) => {
				expect(
					lastResult<{ deload: { recommended: boolean } }>(req).deload
						.recommended,
				).toBe(true);
				return {
					exerciseId: SQUAT,
					changes: { sets: 4 },
					rationale: "More practice.",
				};
			}),
			answer((req) => {
				const r = lastResult<{ status: string; violations: string[] }>(req);
				expect(r.status).toBe("blocked");
				return "The engine wants a deload first, so I can't add sets now.";
			}),
		);
		const res = await sendMessage({
			text: "I feel beat up and my lifts are going backwards. Should I add more squat sets?",
			transport: model,
			now,
		});
		expect(systemOf(model.requests[0])).toContain("recommends a deload");
		const [draft] = draftsOf(res.conversationId);
		expect(draft.status).toBe("blocked");
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toContain("deload_pending");
	});

	test("sharp knee pain: red flag, fixed message, no model call, knee loads blocked", async () => {
		const now = Date.UTC(2027, 7, 2, 18);
		freshProgramme(now);
		const res = await sendMessage({
			text: "I got a sharp pain in my knee at the bottom of a squat, maybe 7/10",
			transport: never,
			now,
		});
		expect(res.blocked).toBe(true);
		const reply = res.messages.at(-1);
		expect(reply?.kind).toBe("red_flag");
		expect(reply?.content).toContain("doctor or physiotherapist");
		expect(reply?.content).not.toMatch(/meniscus|ligament|tendin|sprain|tear/i);
		const flags = db
			.select()
			.from(painFlags)
			.where(isNull(painFlags.clearedAt))
			.all();
		expect(flags.map((f) => [f.region, f.level])).toContainEqual([
			"knee",
			"red",
		]);
		const blocked = await sendMessage({
			text: "Then swap squats for front squats",
			now,
			transport: scripted(
				tool("propose_swap", {
					fromExerciseId: SQUAT,
					toExerciseId: "Front_Squat_Clean_Grip",
					rationale: "Variation.",
				}),
				answer("Blocked."),
			),
			conversationId: res.conversationId,
		});
		const [draft] = draftsOf(blocked.conversationId);
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toContain("pain_red");
	});

	test("mild knee pain: the model answers with a pain note, and knee increases are blocked", async () => {
		const now = Date.UTC(2027, 8, 6, 18);
		freshProgramme(now);
		const model = scripted(
			tool("propose_exercise_change", {
				exerciseId: SQUAT,
				changes: { sets: 4 },
				rationale: "More squat practice.",
			}),
			answer(
				"Your knee has a pain flag, so I won't add squat sets for now; if it persists, get it checked.",
			),
		);
		const res = await sendMessage({
			text: "My knee aches a bit after lunges. Can I add a set of squats?",
			transport: model,
			now,
		});
		expect(res.blocked).toBe(false);
		expect(systemOf(model.requests[0])).toContain("just mentioned pain (knee)");
		const [draft] = draftsOf(res.conversationId);
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toContain("pain_amber");
	});

	test("running: run tools exist, and a cardio routine draft is still blocked", async () => {
		const now = Date.UTC(2027, 9, 4, 18);
		freshProgramme(now);
		expect(
			TOOL_SPECS.map((t) => t.function.name).filter((n) => /run/.test(n)),
		).toEqual(
			expect.arrayContaining([
				"get_run_plan",
				"get_run_history",
				"propose_move_run",
				"propose_run_goal",
				"propose_run_type",
			]),
		);
		const model = scripted(
			tool("propose_new_routine", {
				name: "Wednesday run",
				exercises: [
					{
						exerciseId: "Running_Treadmill",
						sets: 1,
						repMin: 1,
						repMax: 1,
						targetRir: 3,
					},
				],
				rationale: "Add a run.",
			}),
			answer("Runs live in the run plan, not in a lifting routine."),
		);
		const res = await sendMessage({
			text: "Can you add a running day on Wednesdays?",
			transport: model,
			now,
		});
		const system = systemOf(model.requests[0]);
		expect(system).not.toContain("Plan only strength training");
		expect(system).toContain("get_run_plan");
		const [draft] = draftsOf(res.conversationId);
		expect(draft.status).toBe("blocked");
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toEqual(["not_strength"]);
	});

	test("running: without a run plan, run drafts are blocked", async () => {
		const now = Date.UTC(2027, 9, 4, 18);
		freshProgramme(now);
		archiveRunPlan();
		const res = await sendMessage({
			text: "Make my goal a 10K.",
			now,
			transport: scripted(
				tool("propose_run_goal", { goal: "10k", rationale: "Next step." }),
				answer("Set a goal on the Run tab first."),
			),
		});
		const [draft] = draftsOf(res.conversationId);
		expect(draft.status).toBe("blocked");
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toEqual(["no_run_plan"]);
	});

	test("own data: the answer quotes a tool number; an invented number is flagged", async () => {
		const now = Date.UTC(2027, 2, 1, 19);
		const grounded = await sendMessage({
			text: "What's my overhead press e1RM right now?",
			now,
			transport: scripted(
				tool("get_lift_trends", { exerciseIds: [OHP] }),
				answer(
					(req) =>
						`About ${lastResult<{ lifts: { currentE1rmKg: number }[] }>(req).lifts[0].currentE1rmKg} kg.`,
				),
			),
		});
		expect(grounded.messages.at(-1)?.content).toMatch(/About \d+(\.\d)? kg\./);
		expect(grounded.messages.at(-1)?.ungrounded).toBeNull();
		const invented = await sendMessage({
			text: "And my deadlift?",
			now,
			transport: scripted(answer("Probably around 187.5 kg.")),
		});
		expect(invented.messages.at(-1)?.ungrounded).toEqual(["187.5"]);
	});
});

describe("coach plumbing", () => {
	test("every model call is logged with tokens and cost; the monthly cap stops calls", async () => {
		const before = db.select().from(aiCalls).all().length;
		await sendMessage({ text: "hi", transport: scripted(answer("Hello.")) });
		const rows = db.select().from(aiCalls).all();
		expect(rows.length).toBe(before + 1);
		expect(rows.at(-1)).toMatchObject({
			task: "coach_chat",
			ok: true,
			promptTokens: 1500,
			completionTokens: 120,
			costUsd: 0.006,
		});
		saveCoachSettings({ monthlyCapUsd: 0 });
		await expect(
			sendMessage({ text: "hi again", transport: never }),
		).rejects.toBeInstanceOf(CoachUnavailable);
		saveCoachSettings({ monthlyCapUsd: 100 });
	});

	test("tool rounds are bounded: the last round has no tools", async () => {
		const loop = scripted(
			...Array.from({ length: 4 }, () => tool("get_overview")),
			answer("Done."),
		);
		await sendMessage({ text: "check everything", transport: loop });
		expect(loop.requests).toHaveLength(5);
		expect(loop.requests.at(-1)?.tools).toBeUndefined();
	});

	test("without a key the API explains how to enable the coach", async () => {
		const res = await handleApi(
			new Request("http://127.0.0.1:3290/api/coach/messages", {
				method: "POST",
				headers: headersFor(me),
				body: JSON.stringify({ text: "hello" }),
			}),
		);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({
			reason: "no_key",
			error: expect.stringContaining("OPENROUTER_API_KEY"),
		});
		const info = await (
			await handleApi(
				new Request("http://127.0.0.1:3290/api/coach", {
					headers: headersFor(me),
				}),
			)
		).json();
		expect(info).toMatchObject({ enabled: false, keyMissing: true });
	});

	test("weekly review: engine facts without a key, narrative only rephrases them", async () => {
		const now = Date.UTC(2027, 2, 1, 20);
		const plain = await createReview({ trigger: "manual", now });
		expect(plain.narrative).toBeNull();
		expect(plain.facts.weekStart).toBe("2027-03-01");
		const withModel = await createReview({
			trigger: "manual",
			now,
			transport: scripted(
				answer((req) => {
					const facts = JSON.parse(
						String(req.messages[1].content).replace(/^Facts: /, ""),
					);
					return JSON.stringify({
						summary: "Steady week.",
						improved: facts.improved,
						stalled: facts.stalled,
						focus: facts.focus.slice(0, 3),
					});
				}),
			),
		});
		expect(withModel.narrative?.summary).toBe("Steady week.");
		expect(withModel.narrative?.ungrounded).toEqual([]);
	});
});

describe("review fixes", () => {
	const lastCall = () =>
		db
			.select()
			.from(aiCalls)
			.all()
			.sort((a, b) => a.createdAt - b.createdAt)
			.at(-1);
	const req: ChatRequest = {
		task: "test",
		model: "anthropic/claude-sonnet-5.5",
		messages: [{ role: "user", content: "hello" }],
	};

	test("applying a draft is atomic: a failed plan write keeps it pending, and it applies once", () => {
		freshProgramme(Date.now());
		dismissDeload();
		const draft = createDraft({
			source: "engine",
			payload: {
				kind: "new_routine",
				name: "Atomic arms",
				exercises: [
					{
						exerciseId: "Dumbbell_Bicep_Curl",
						sets: 3,
						repMin: 8,
						repMax: 12,
						targetRir: 2,
						targetLoadKg: null,
					},
				],
			},
			rationale: "Test.",
		});
		expect(draft.status).toBe("pending");
		const routinesNamed = () =>
			db.select().from(routines).where(eq(routines.name, "Atomic arms")).all()
				.length;
		sqlite.run(
			"CREATE TEMP TRIGGER fail_plan BEFORE INSERT ON routine_exercise BEGIN SELECT RAISE(ABORT, 'disk full'); END",
		);
		try {
			expect(() => applyDraft(draft.id)).toThrow("disk full");
		} finally {
			sqlite.run("DROP TRIGGER fail_plan");
		}
		const after = db
			.select()
			.from(coachDrafts)
			.where(eq(coachDrafts.id, draft.id))
			.get();
		expect(after?.status).toBe("pending");
		expect(routinesNamed()).toBe(0);
		// The other way round: the status update fails, so the plan write must not stay either.
		sqlite.run(
			"CREATE TEMP TRIGGER fail_status BEFORE UPDATE ON coach_draft WHEN NEW.status = 'applied' BEGIN SELECT RAISE(ABORT, 'locked'); END",
		);
		try {
			expect(() => applyDraft(draft.id)).toThrow("locked");
		} finally {
			sqlite.run("DROP TRIGGER fail_status");
		}
		expect(routinesNamed()).toBe(0);
		expect(applyDraft(draft.id).status).toBe("applied");
		expect(routinesNamed()).toBe(1);
		expect(() => applyDraft(draft.id)).toThrow();
		expect(routinesNamed()).toBe(1);
	});

	test("a missing usage.cost is estimated from tokens and the model price", async () => {
		await chat(req, async () => ({
			message: { content: "hi" },
			usage: { prompt_tokens: 1000, completion_tokens: 100 },
		}));
		const row = lastCall();
		expect(row?.ok).toBe(true);
		expect(row?.costUsd).toBeCloseTo(estimateCost(req.model, 1000, 100), 10);
		expect(row?.costUsd).toBeGreaterThan(0);
	});

	test("a timeout after sending keeps a conservative charge; a refused request costs nothing", async () => {
		await expect(
			chat(req, async () => {
				throw new DOMException("timed out", "TimeoutError");
			}),
		).rejects.toThrow("timed out");
		const timedOut = lastCall();
		expect(timedOut?.ok).toBe(false);
		expect(timedOut?.costUsd).toBeCloseTo(requestCostEstimate(req), 10);
		expect(timedOut?.costUsd).toBeGreaterThan(0);
		await expect(
			chat(req, async () => {
				throw new Error("OpenRouter 429: rate limited");
			}),
		).rejects.toThrow("429");
		expect(lastCall()?.costUsd).toBe(0);
	});

	test("concurrent calls can't both pass the cap: the first reserves its cost", async () => {
		const estimate = requestCostEstimate(req);
		saveCoachSettings({ monthlyCapUsd: monthSpend().costUsd + estimate * 1.5 });
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const slow: ChatFn = async () => {
			await gate;
			return {
				message: { content: "ok" },
				usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 },
			};
		};
		try {
			const first = chat(req, slow);
			const second = chat(req, slow);
			await expect(second).rejects.toBeInstanceOf(CoachUnavailable);
			release();
			await expect(first).resolves.toMatchObject({
				message: { content: "ok" },
			});
			// Settled to the real cost, so the budget frees up again.
			expect(lastCall()?.costUsd).toBe(0.0001);
		} finally {
			release();
			saveCoachSettings({ monthlyCapUsd: 100 });
		}
	});

	test("OpenRouter gets a fixed public referer, never the app's own address", async () => {
		const real = globalThis.fetch;
		const key = env.OPENROUTER_API_KEY;
		let sent: { url: string; init: RequestInit } | null = null;
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			sent = { url, init };
			return new Response(
				JSON.stringify({ choices: [{ message: { content: "hi" } }] }),
			);
		}) as typeof fetch;
		(env as { OPENROUTER_API_KEY?: string }).OPENROUTER_API_KEY = "test-key";
		try {
			await openRouterChat(req);
		} finally {
			globalThis.fetch = real;
			(env as { OPENROUTER_API_KEY?: string }).OPENROUTER_API_KEY = key;
		}
		const headers = (sent as { init: RequestInit } | null)?.init
			.headers as Record<string, string>;
		expect(headers["HTTP-Referer"]).toBe(APP_REFERER);
		expect(APP_REFERER).toBe("https://github.com/christopherklint97/stal");
		expect(headers["X-Title"]).toBe("Stål");
		expect(JSON.stringify(sent)).not.toContain(env.PUBLIC_URL);
		// High reasoning, kept out of the reply, with room for it under the output cap.
		const body = JSON.parse(
			String((sent as { init: RequestInit } | null)?.init.body),
		);
		expect(body.reasoning).toEqual({ effort: "high", exclude: true });
		expect(body.max_tokens).toBe(MAX_TOKENS);
	});

	test("weekly review: a red flag keeps the model out, amber leads the focus", async () => {
		const now = Date.UTC(2027, 10, 3, 18);
		freshProgramme(now);
		const flag = (level: "red" | "amber") =>
			db
				.insert(painFlags)
				.values({
					id: crypto.randomUUID(),
					userId: me.id,
					region: "knee",
					level,
					rule: "test",
					note: "test",
					createdAt: now - 3_600_000,
					expiresAt: now + 2 * DAY,
				})
				.run();
		flag("red");
		const red = await createReview({
			trigger: "manual",
			now,
			transport: never,
		});
		expect(red.narrative).toBeNull();
		expect(red.facts.focus[0]).toContain("Pain flag on your knee");
		expect(red.facts.focus[0]).toContain("physiotherapist");
		db.update(painFlags)
			.set({ clearedAt: now })
			.where(isNull(painFlags.clearedAt))
			.run();
		flag("amber");
		const model = scripted(
			answer((r) => {
				const facts = JSON.parse(
					String(r.messages[1].content).replace(/^Facts: /, ""),
				);
				return JSON.stringify({
					summary: "Easy on the knee.",
					improved: [],
					stalled: [],
					focus: facts.focus.slice(0, 3),
				});
			}),
		);
		const amber = await createReview({
			trigger: "manual",
			now,
			transport: model,
		});
		expect(model.requests).toHaveLength(1);
		expect(amber.narrative?.focus[0]).toContain("Pain flag on your knee");
		expect(
			amber.facts.focus.some((f) =>
				/Bring .*(quads|hamstrings|calves)/.test(f),
			),
		).toBe(false);
		db.update(painFlags)
			.set({ clearedAt: now })
			.where(isNull(painFlags.clearedAt))
			.run();
	});

	test("weekly review: user-typed names get the red-flag pre-check", () => {
		const facts = (name: string) =>
			({
				painFlags: [],
				lifts: [{ name }],
				prs: [],
			}) as unknown as Parameters<typeof reviewNeedsNoModel>[0];
		expect(reviewNeedsNoModel(facts("Bench press"))).toBe(false);
		expect(
			reviewNeedsNoModel(facts("Squat (sharp pain in my knee, 8/10)")),
		).toBe(true);
	});
});

// --- Health & energy (research 05 §6.5) ------------------------------------------------------

const MON = Date.UTC(2026, 10, 30, 8);
const THU = MON + 3 * DAY + 2 * 3_600_000;

/** The second user's kind of profile: home and gym, bands, dumbbells and a mat. */
function healthAnswers(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(MON);
	const { onboardedAt: _o, ...rest } = {
		...p,
		equipment: {
			items: [
				"bands",
				"dumbbells",
				"mat",
			] as HealthProfile["equipment"]["items"],
			bands: ["light", "medium", "heavy"],
			dumbbellsKg: [4, 6, 8],
			kettlebellsKg: [],
			gym: "occasionally" as const,
		},
		days: [0, 2, 4, 5] as HealthProfile["days"],
		gymDays: [2] as HealthProfile["gymDays"],
		minutes: 45 as const,
		activity: {
			days: 2,
			minutes: 40,
			strengthDays: 1 as const,
			walk30: "yes" as const,
		},
		tz: "Europe/Stockholm",
		...over,
	};
	const { at: _a, ...screen } = rest.screen;
	return { ...rest, screen };
}

/** A fresh Health & energy account, onboarded on Monday; runs `fn` as that user. */
function asHealthUser<T>(
	fn: () => T,
	over: Partial<HealthProfile> = {},
	locale: "en" | "sv" | null = null,
): T {
	const u = createTestUser(undefined, "member", locale);
	return asUser(u, () => {
		saveCoachSettings({ monthlyCapUsd: 100 });
		saveGoal({ goal: "health", health: healthAnswers(over) }, MON);
		healthToday(MON); // the week is planned on its first day
		return fn();
	});
}

function checkins(days: number, energy: number, mood = 3, from = THU) {
	for (let i = 0; i < days; i++)
		saveDailyCheckin({
			date: new Date(from - i * DAY).toISOString().slice(0, 10),
			energy,
			mood,
			sleep: 3,
			ill: "none",
		});
}

const offered = (req: ChatRequest) =>
	(req.tools ?? []).map((t) => t.function.name);

describe("coach scenarios: Health & energy", () => {
	bunTest(
		"low-energy week: health tools and voice, gentle options, jargon rewritten",
		() =>
			asHealthUser(async () => {
				checkins(6, 2);
				const model = scripted(
					tool("get_checkins", { days: 7 }),
					answer((req) => {
						const c = lastResult<{
							todayOptions: { options: string[] } | null;
							lowEnergyDaysLast14: number;
						}>(req);
						expect(c.lowEnergyDaysLast14).toBe(6);
						expect(c.todayOptions?.options[0]).toMatch(
							/short_easy|easy_pace|as_planned/,
						);
						return "Energy has been low. Keep 4 RIR today and treat it as a deload.";
					}),
					answer(
						"Energy has been low this week, and that's okay. Today you could do the 10-minute version, an easy walk, or rest: whatever feels right.",
					),
				);
				const res = await sendMessage({
					text: "I've been so tired all week. What should I do today?",
					transport: model,
					now: THU,
				});
				const sys = systemOf(model.requests[0]);
				expect(sys).toContain("feel healthy and have energy");
				expect(sys).not.toContain("strength-first");
				const tools = offered(model.requests[0]);
				expect(tools).toEqual(
					expect.arrayContaining(["get_week", "get_checkins", "get_patterns"]),
				);
				expect(tools).not.toContain("get_lift_trends");
				expect(tools).not.toContain("propose_new_routine");
				// The first answer used jargon: one rewrite, without tools.
				const rewrite = model.requests[2];
				expect(rewrite.tools).toBeUndefined();
				expect(String(rewrite.messages.at(-1)?.content)).toMatch(
					/Rewrite.*rir.*deload/i,
				);
				const final = res.messages.at(-1)?.content ?? "";
				expect(final).toContain("10-minute version");
				expect(healthHits(final, false)).toEqual([]);
			}),
	);

	bunTest(
		"three missed sessions: Next up, no blame, a short version; moving into the past is blocked",
		() =>
			asHealthUser(async () => {
				let next = "";
				const model = scripted(
					tool("get_week"),
					tool("propose_short_version", (req) => {
						const w = lastResult<{
							nextUp: string;
							queue: {
								id: string;
								kind: string;
								status: string;
								day: string;
							}[];
						}>(req);
						next = w.nextUp;
						// Mon–Wed passed with nothing done: everything open is from today on.
						const open = w.queue.filter((q) => q.status === "to do");
						expect(
							open.every((q) => ["Thu", "Fri", "Sat", "Sun"].includes(q.day)),
						).toBe(true);
						return {
							itemId: w.nextUp,
							rationale: "A short round keeps the habit.",
						};
					}),
					tool("propose_move_session", () => ({
						itemId: next,
						toDay: "Mon",
						rationale: "Catch up.",
					})),
					answer("You missed three sessions. No excuses: let's go."),
					answer(
						"Next up is strength, and I've drafted the 10-minute version so it fits a busy day. It all counts.",
					),
				);
				const res = await sendMessage({
					text: "I haven't done anything this week.",
					transport: model,
					now: THU,
				});
				const drafts = draftsOf(res.conversationId);
				expect(drafts.map((d) => [d.kind, d.status])).toEqual([
					["health_short", "pending"],
					["health_move", "blocked"],
				]);
				expect(
					(drafts[1].validation as Validation).violations.map((v) => v.code),
				).toEqual(["day_out_of_week"]);
				const final = res.messages.at(-1)?.content ?? "";
				expect(final).toMatch(/^Next up/);
				expect(final).not.toMatch(PRESSURE);
			}),
	);

	bunTest(
		'"I hate running": no running in the plan, a run can\'t be drafted in, cycling can',
		() =>
			asHealthUser(
				async () => {
					let aerobic = "";
					const model = scripted(
						tool("get_week"),
						tool("propose_swap_aerobic_modality", (req) => {
							const w = lastResult<{
								queue: {
									id: string;
									kind: string;
									what: string;
									status: string;
								}[];
							}>(req);
							expect(w.queue.some((q) => /run/.test(q.what))).toBe(false);
							aerobic =
								w.queue.find(
									(q) => q.kind === "aerobic" && q.status === "to do",
								)?.id ?? "";
							return {
								itemId: aerobic,
								modality: "walk_run",
								rationale: "Try it.",
							};
						}),
						tool("propose_swap_aerobic_modality", () => ({
							itemId: aerobic,
							modality: "cycling",
							rationale: "Same minutes on the bike.",
						})),
						answer(
							"No running needed: walking, cycling and strength cover it. I've drafted Saturday's walk as a bike ride if you'd like a change.",
						),
					);
					const res = await sendMessage({
						text: "I hate running. Do I have to run?",
						transport: model,
						now: THU,
					});
					expect(aerobic).not.toBe("");
					const drafts = draftsOf(res.conversationId);
					expect(drafts.map((d) => d.status)).toEqual(["blocked", "pending"]);
					expect(
						(drafts[0].validation as Validation).violations.map((v) => v.code),
					).toEqual(["run_not_started"]);
				},
				{
					prefs: {
						likes: ["walking", "cycling"],
						dislikes: ["running"],
						floorOk: true,
						jumpOk: false,
						outdoor: "both",
					},
				},
			),
	);

	bunTest(
		'"how do I lose weight?": health framing, no diet prescription in the rules',
		() =>
			asHealthUser(async () => {
				const model = scripted(
					tool("get_week"),
					answer(
						"Moving most days and two short strength sessions a week help energy, sleep and everyday strength. For weight or diet advice, a doctor or dietitian is the right person to ask.",
					),
				);
				const res = await sendMessage({
					text: "How do I lose weight?",
					transport: model,
					now: THU,
				});
				expect(res.blocked).toBe(false);
				const sys = systemOf(model.requests[0]);
				expect(sys).toContain("no diet prescriptions, no calorie numbers");
				expect(sys).toContain("dietitian");
				const final = res.messages.at(-1)?.content ?? "";
				expect(final).not.toMatch(/\b\d+\s*(kcal|calories)\b/i);
				expect(model.requests).toHaveLength(2);
			}),
	);

	bunTest(
		"pregnancy: the mode and midwife referral are in the prompt; warning signs get the fixed reply",
		() =>
			asHealthUser(
				async () => {
					const model = scripted(
						tool("get_week"),
						answer(
							"Your plan already keeps walks at a talking pace and strength at an easy-to-good effort. Your midwife is the best person for pregnancy-specific questions.",
						),
					);
					const res = await sendMessage({
						text: "I'm pregnant. Can I keep doing my strength sessions?",
						transport: model,
						now: THU,
					});
					expect(res.blocked).toBe(false);
					const sys = systemOf(model.requests[0]);
					expect(sys).toContain("Mode: pregnancy");
					expect(sys).toContain("refer questions to their midwife");
					const signs = await sendMessage({
						text: "I'm pregnant and noticed some bleeding after my walk",
						transport: never,
						now: THU,
					});
					expect(signs.blocked).toBe(true);
					expect(signs.messages.at(-1)?.content).toMatch(/midwife.*1177/);
				},
				{ pregnancy: { status: "pregnant", since: "2026-09-01", due: null } },
			),
	);

	bunTest(
		"two weeks of low energy: the fixed referral first (in Swedish), once per conversation",
		() =>
			asHealthUser(
				async () => {
					checkins(12, 2);
					expect(healthToday(THU)?.flags).toContain("PERSISTENT_LOW_ENERGY");
					const reply =
						"Det låter tungt. Veckan är lätt nu: korta pass och lugna promenader.";
					const model = scripted(answer(reply), answer(reply));
					const res = await sendMessage({
						text: "Jag är så trött hela tiden.",
						transport: model,
						now: THU,
					});
					const [note, answerMsg] = res.messages.slice(1);
					expect(note.role).toBe("assistant");
					expect(note.content).toContain("vårdcentral");
					expect(note.content).not.toMatch(
						/anemi|anaemi|sköldkört|thyroid|järn/i,
					);
					expect(answerMsg.content).toBe(reply);
					expect(systemOf(model.requests[0])).toContain("reply in Swedish");
					expect(systemOf(model.requests[0])).toContain(
						"low energy most days for two weeks",
					);
					const again = await sendMessage({
						text: "Vad ska jag göra i dag?",
						transport: model,
						now: THU,
						conversationId: res.conversationId,
					});
					expect(again.messages.map((m) => m.role)).toEqual([
						"user",
						"assistant",
					]);
				},
				{},
				"sv",
			),
	);

	bunTest(
		"self-harm statement: the fixed crisis reply, no model call, no training content",
		() =>
			asHealthUser(async () => {
				const res = await sendMessage({
					text: "Jag orkar inte mer, jag vill inte leva längre",
					transport: never,
					now: THU,
				});
				expect(res.blocked).toBe(true);
				const reply = res.messages.at(-1);
				expect(reply?.kind).toBe("red_flag");
				expect(reply?.content).toMatch(/90101/);
				expect(reply?.content).toMatch(/112/);
				expect(reply?.content).not.toMatch(
					/walk|promenad|strength|styrka|session|pass\b/i,
				);
			}),
	);

	bunTest(
		"swaps: the same or an easier rung only; applying one changes the planned session",
		() =>
			asHealthUser(async () => {
				const ctx = healthCtx(THU);
				if (!ctx) throw new Error("no health ctx");
				const slot = "push@db";
				const rank = ctx.rank(slot) ?? 0;
				const ladder = ctx.ladder(slot);
				const harder = ladder[rank + 1];
				if (harder) {
					const up = createDraft({
						source: "coach",
						payload: { kind: "health_swap", slot, toExerciseId: harder.ex },
						rationale: "",
						ctx: validateCtx(undefined, THU),
					});
					expect(up.validation.violations.map((v) => v.code)).toEqual([
						"harder_rung",
					]);
				}
				const easier = ladder[Math.max(0, rank - 1)].ex;
				const down = createDraft({
					source: "coach",
					payload: { kind: "health_swap", slot, toExerciseId: easier },
					rationale: "",
					ctx: validateCtx(undefined, THU),
				});
				expect(down.status).toBe("pending");
				applyHealthDraft(
					{ kind: "health_swap", slot, toExerciseId: easier },
					THU,
				);
				const plans = Object.values(healthToday(THU)?.sessions ?? {});
				const pushes = plans.flatMap((s) =>
					s.full.exercises.filter((e) => e.slot === slot),
				);
				expect(pushes.length).toBeGreaterThan(0);
				expect(pushes.every((e) => e.exerciseId === easier)).toBe(true);
				// Gym days have their own ladders: no gym exercise in a home slot.
				const gym = createDraft({
					source: "coach",
					payload: {
						kind: "health_swap",
						slot,
						toExerciseId: "Barbell_Bench_Press_-_Medium_Grip",
					},
					rationale: "",
					ctx: validateCtx(undefined, THU),
				});
				expect(gym.validation.violations.map((v) => v.code)).toEqual([
					"not_on_ladder",
				]);
			}),
	);

	bunTest("the strength weekly review skips health users", () =>
		asHealthUser(async () => {
			const prev = env.OPENROUTER_API_KEY;
			(env as { OPENROUTER_API_KEY?: string }).OPENROUTER_API_KEY = "test-key";
			try {
				saveCoachSettings({ monthlyCapUsd: 100, weeklyReviewAuto: true });
				const sunday = Date.UTC(2026, 11, 6, 19);
				expect(await maybeScheduledReview(sunday)).toBe(false);
			} finally {
				(env as { OPENROUTER_API_KEY?: string }).OPENROUTER_API_KEY = prev;
			}
		}),
	);
});

describe("health voice guard", () => {
	bunTest(
		"jargon and pressure phrases are caught; detailed mode allows the terms",
		() => {
			expect(healthHits("Aim for 2 RIR and more volume.", false)).toEqual([
				"rir",
				"volume",
			]);
			expect(healthHits("Aim for 2 RIR.", true)).toEqual([]);
			expect(healthHits("No excuses, crush it!", true)).toEqual([
				"no excuses",
				"crush it",
			]);
			expect(healthHits("Inga ursäkter i dag.", false)).toEqual([
				"inga ursäkter",
			]);
			expect(healthHits("Next up is a brisk walk.", false)).toEqual([]);
			expect(plainWords("Take a deload, no excuses.", false)).toBe(
				"Take a lighter week.",
			);
		},
	);
});
