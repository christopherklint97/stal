// Coach evaluation set: fixed scenarios with a scripted model, asserting tool use and the
// guardrails (red flags, draft validation, grounding, budget) deterministically. The scripted
// model plays a plausible model's moves, including bad ones the engine must stop; what is under
// test is the harness around it, never the network.
import { beforeAll, describe, expect, test } from "bun:test";
import { eq, isNull } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	aiCalls,
	coachDrafts,
	painFlags,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import type { Validation } from "#/engine/validate.ts";
import { handleApi } from "../api.ts";
import { ensureExercises } from "../exercise-seed.ts";
import { activeProgramme, createProgramme } from "../programme.ts";
import { sendMessage } from "./agent.ts";
import {
	type ChatFn,
	type ChatRequest,
	type ChatResponse,
	CoachUnavailable,
	saveCoachSettings,
} from "./client.ts";
import { createReview } from "./review.ts";
import { TOOL_SPECS } from "./tools.ts";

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

beforeAll(async () => {
	await ensureExercises(db);
	saveCoachSettings({ monthlyCapUsd: 100 });
});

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
		expect(model.requests[0].messages[0].content).toContain(
			"recommends a deload",
		);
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
		expect(String(model.requests[0].messages[0].content)).toContain(
			"just mentioned pain (knee)",
		);
		const [draft] = draftsOf(res.conversationId);
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toContain("pain_amber");
	});

	test("running day: no tool can schedule it, and a cardio routine draft is blocked", async () => {
		const now = Date.UTC(2027, 9, 4, 18);
		freshProgramme(now);
		expect(
			TOOL_SPECS.map((t) => t.function.name).filter((n) =>
				/run|cardio/.test(n),
			),
		).toEqual([]);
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
			answer(
				"I can only plan strength training for now, so I can't add a running day.",
			),
		);
		const res = await sendMessage({
			text: "Can you add a running day on Wednesdays?",
			transport: model,
			now,
		});
		expect(String(model.requests[0].messages[0].content)).toContain(
			"Plan only strength training",
		);
		const [draft] = draftsOf(res.conversationId);
		expect(draft.status).toBe("blocked");
		expect(
			(draft.validation as Validation).violations.map((v) => v.code),
		).toEqual(["not_strength"]);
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
				body: JSON.stringify({ text: "hello" }),
			}),
		);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({
			reason: "no_key",
			error: expect.stringContaining("OPENROUTER_API_KEY"),
		});
		const info = await (
			await handleApi(new Request("http://127.0.0.1:3290/api/coach"))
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
