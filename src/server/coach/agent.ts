// The coach conversation loop: red-flag pre-check, then the model with tools, bounded rounds,
// every message stored. Grounding: numbers in the final answer must appear in what the tools
// returned (or the user wrote); others are flagged in the UI as unverified (03 §2.5).
import { asc, desc, eq, isNull } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	coachConversations,
	coachDrafts,
	coachMessages,
	painFlags,
	type StoredToolCall,
} from "#/db/schema/index.ts";
import {
	AMBER_FLAG_DAYS,
	checkRedFlags,
	RED_FLAG_DAYS,
	type RedFlagResult,
} from "#/engine/red-flags.ts";
import { mineAnd, owned, uid } from "../context.ts";
import { coachFixtures } from "../env.ts";
import { HttpError } from "../http.ts";
import {
	type ChatFn,
	type ChatMessage,
	CoachUnavailable,
	chat,
	coachEnabled,
	emptyAnswerMessage,
	models,
	noKeyMessage,
	openRouterChat,
} from "./client.ts";
import { fixtureChat } from "./fixtures.ts";
import {
	healthHits,
	plainWords,
	referralNote,
	rewriteRequest,
} from "./health-guard.ts";
import { toolsFor } from "./health-tools.ts";
import { systemPrompt } from "./prompt.ts";
import { loadCoachData, runTool } from "./tools.ts";

const DAY = 86_400_000;
/** Tool rounds per user message; the last round has no tools, which forces an answer. */
export const MAX_TOOL_ROUNDS = 5;
export const MAX_CALLS_PER_ROUND = 6;
/** Conversation messages sent as history. */
const HISTORY = 30;

export type MessageDto = {
	id: string;
	role: "user" | "assistant" | "tool";
	content: string;
	kind: "chat" | "red_flag";
	toolName: string | null;
	draftId: string | null;
	ungrounded: string[] | null;
	createdAt: number;
};

export type ConversationDto = {
	id: string;
	title: string;
	updatedAt: number;
	messages: MessageDto[];
};

const transportFor = (override?: ChatFn): ChatFn =>
	override ?? (coachFixtures ? fixtureChat : openRouterChat);

function toDto(m: typeof coachMessages.$inferSelect): MessageDto {
	const result = m.toolResult as { draftId?: string } | null;
	return {
		id: m.id,
		role: m.role as MessageDto["role"],
		content: m.content,
		kind: m.kind as MessageDto["kind"],
		toolName: m.toolName,
		draftId: result?.draftId ?? null,
		ungrounded: m.ungrounded,
		createdAt: m.createdAt,
	};
}

export function listConversations() {
	return db
		.select()
		.from(coachConversations)
		.where(mineAnd(coachConversations, isNull(coachConversations.archivedAt)))
		.orderBy(desc(coachConversations.updatedAt))
		.limit(30)
		.all();
}

export function getConversation(id: string): ConversationDto {
	const c = db
		.select()
		.from(coachConversations)
		.where(owned(coachConversations, id))
		.get();
	if (!c) throw new HttpError(404, "not found");
	const messages = db
		.select()
		.from(coachMessages)
		.where(mineAnd(coachMessages, eq(coachMessages.conversationId, id)))
		.orderBy(asc(coachMessages.createdAt))
		.all()
		.map(toDto);
	return { id: c.id, title: c.title, updatedAt: c.updatedAt, messages };
}

export function archiveConversation(id: string) {
	const done = db
		.update(coachConversations)
		.set({ archivedAt: Date.now() })
		.where(owned(coachConversations, id))
		.returning({ id: coachConversations.id })
		.all();
	if (done.length === 0) throw new HttpError(404, "not found");
}

let clock = 0;
/** Strictly increasing timestamps so messages keep their order within one millisecond. */
const stamp = () => {
	clock = Math.max(Date.now(), clock + 1);
	return clock;
};

function store(
	conversationId: string,
	m: Partial<typeof coachMessages.$inferInsert> & { role: string },
) {
	return db
		.insert(coachMessages)
		.values({
			id: crypto.randomUUID(),
			conversationId,
			createdAt: stamp(),
			...m,
			userId: uid(),
		})
		.returning()
		.get();
}

/** Record pain flags from a red-flag check (red: a week, amber: a few days). */
export function recordPainFlags(
	r: RedFlagResult,
	note: string,
	now = Date.now(),
) {
	for (const { region, level } of r.regions) {
		const rule =
			r.hits.find((h) => (h.region ?? "whole_body") === region)?.rule ?? "pain";
		db.insert(painFlags)
			.values({
				id: crypto.randomUUID(),
				userId: uid(),
				region,
				level,
				rule,
				note: note.slice(0, 300),
				createdAt: now,
				expiresAt:
					now + (level === "red" ? RED_FLAG_DAYS : AMBER_FLAG_DAYS) * DAY,
			})
			.run();
	}
}

/** Numbers worth checking: decimals or anything above 10 (small counts are conversational). */
const NUMBER = /(?<![\w.])(\d+(?:[.,]\d+)?)(?![\w])/g;

export function ungroundedNumbers(
	answer: string,
	sources: readonly string[],
): string[] {
	const known = new Set<number>();
	for (const src of sources)
		for (const m of src.matchAll(/-?\d+(?:\.\d+)?/g)) {
			const v = Math.abs(Number(m[0]));
			known.add(v);
			known.add(Math.round(v));
			known.add(Math.round(v * 10) / 10);
			known.add(Math.round(v * 2) / 2);
		}
	const out: string[] = [];
	for (const m of answer.matchAll(NUMBER)) {
		const v = Number(m[1].replace(",", "."));
		if (Number.isInteger(v) && v <= 10) continue;
		if (v >= 1900 && v <= 2100) continue; // years
		if (!known.has(v) && !known.has(Math.round(v * 10) / 10)) out.push(m[1]);
	}
	return [...new Set(out)];
}

export type SendResult = {
	conversationId: string;
	messages: MessageDto[];
	/** The model was not called (red flag). */
	blocked: boolean;
};

export async function sendMessage(input: {
	conversationId?: string | null;
	text: string;
	transport?: ChatFn;
	now?: number;
}): Promise<SendResult> {
	const text = input.text.trim().slice(0, 4000);
	if (!text) throw new HttpError(400, "empty message");
	const now = input.now ?? Date.now();
	let conversationId = input.conversationId ?? null;
	if (conversationId) {
		const c = db
			.select()
			.from(coachConversations)
			.where(owned(coachConversations, conversationId))
			.get();
		if (!c) throw new HttpError(404, "conversation not found");
		db.update(coachConversations)
			.set({ updatedAt: now })
			.where(owned(coachConversations, conversationId))
			.run();
	} else {
		conversationId = crypto.randomUUID();
		db.insert(coachConversations)
			.values({
				id: conversationId,
				userId: uid(),
				title: text.slice(0, 60),
				updatedAt: now,
			})
			.run();
	}
	const created: MessageDto[] = [
		toDto(store(conversationId, { role: "user", content: text })),
	];

	// 1. Red flags: deterministic, before any model call (02 §7).
	const flags = checkRedFlags(text);
	if (flags.level === "urgent" || flags.level === "stop") {
		recordPainFlags(flags, text, now);
		created.push(
			toDto(
				store(conversationId, {
					role: "assistant",
					content: flags.message ?? "",
					kind: "red_flag",
				}),
			),
		);
		return { conversationId, messages: created, blocked: true };
	}
	if (flags.level === "caution") recordPainFlags(flags, text, now);

	if (!input.transport && !coachEnabled())
		throw new CoachUnavailable("no_key", noKeyMessage());
	const transport = transportFor(input.transport);

	// 2. Context and history.
	const data = loadCoachData(now);
	const tools = toolsFor(data);
	const specs = Object.values(tools).map((t) => t.spec);
	// Health & energy: the fixed referral note for persistent low energy or mood, once per
	// conversation, before the model says anything (research 05 §6.4).
	const referral = data.health ? referralNote(data.health.flags) : null;
	if (
		referral &&
		!db
			.select({ id: coachMessages.id })
			.from(coachMessages)
			.where(
				mineAnd(
					coachMessages,
					eq(coachMessages.conversationId, conversationId),
					eq(coachMessages.content, referral),
				),
			)
			.get()
	)
		created.push(
			toDto(store(conversationId, { role: "assistant", content: referral })),
		);
	const history = db
		.select()
		.from(coachMessages)
		.where(
			mineAnd(
				coachMessages,
				eq(coachMessages.conversationId, conversationId),
				eq(coachMessages.kind, "chat"),
			),
		)
		.orderBy(desc(coachMessages.createdAt))
		.limit(HISTORY)
		.all()
		.reverse();
	// Don't start the history on an orphaned tool result.
	while (history.length && history[0].role === "tool") history.shift();
	const messages: ChatMessage[] = [
		{ role: "system", content: systemPrompt(data, flags) },
		...history.map((m): ChatMessage => {
			if (m.role === "assistant")
				return {
					role: "assistant",
					content: m.content || null,
					...(m.toolCalls?.length
						? {
								tool_calls: m.toolCalls.map((c) => ({
									id: c.id,
									type: "function" as const,
									function: { name: c.name, arguments: c.arguments },
								})),
							}
						: {}),
				};
			if (m.role === "tool")
				return {
					role: "tool",
					tool_call_id: m.toolCallId ?? "",
					content: m.content,
				};
			return { role: "user", content: m.content };
		}),
	];
	const sources: string[] = [text, systemText(messages[0])];

	// 3. Tool loop.
	for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
		const last = round === MAX_TOOL_ROUNDS - 1;
		const res = await chat(
			{
				task: "coach_chat",
				model: models().chat,
				messages,
				tools: last ? undefined : specs,
			},
			transport,
		);
		const calls = (res.message.tool_calls ?? []).slice(0, MAX_CALLS_PER_ROUND);
		if (calls.length === 0 || last) {
			let answer = (res.message.content ?? "").trim() || emptyAnswerMessage();
			if (data.health)
				answer = await healthVoice(
					answer,
					data.health.profile.detailed,
					[...messages, { role: "assistant", content: answer }],
					transport,
				);
			const ungrounded = ungroundedNumbers(answer, sources);
			created.push(
				toDto(
					store(conversationId, {
						role: "assistant",
						content: answer,
						ungrounded: ungrounded.length ? ungrounded : null,
					}),
				),
			);
			break;
		}
		const stored: StoredToolCall[] = calls.map((c) => ({
			id: c.id,
			name: c.function.name,
			arguments: c.function.arguments,
		}));
		store(conversationId, {
			role: "assistant",
			content: res.message.content ?? "",
			toolCalls: stored,
		});
		messages.push({
			role: "assistant",
			content: res.message.content ?? null,
			tool_calls: calls,
		});
		for (const c of calls) {
			const result = runTool(
				c.function.name,
				c.function.arguments,
				{ data, conversationId },
				tools,
			);
			const json = JSON.stringify(result);
			sources.push(json);
			const row = store(conversationId, {
				role: "tool",
				content: json,
				toolCallId: c.id,
				toolName: c.function.name,
				toolResult: result,
			});
			if (tools[c.function.name]?.write) created.push(toDto(row));
			messages.push({ role: "tool", tool_call_id: c.id, content: json });
		}
	}
	return { conversationId, messages: created, blocked: false };
}

/**
 * The Health & energy voice check on a final answer: one rewrite when it uses jargon or
 * pressure phrases, then plain-word substitution if the rewrite still slips.
 */
async function healthVoice(
	answer: string,
	detailed: boolean,
	messages: ChatMessage[],
	transport: ChatFn,
): Promise<string> {
	const hits = healthHits(answer, detailed);
	if (hits.length === 0) return answer;
	try {
		const res = await chat(
			{
				task: "coach_chat",
				model: models().chat,
				messages: [
					...messages,
					{ role: "user", content: rewriteRequest(hits) },
				],
			},
			transport,
		);
		const again = (res.message.content ?? "").trim();
		if (again && healthHits(again, detailed).length === 0) return again;
		return plainWords(again || answer, detailed);
	} catch {
		return plainWords(answer, detailed);
	}
}

/** Drafts created in a conversation (for draft cards). */
export function conversationDrafts(conversationId: string) {
	return db
		.select()
		.from(coachDrafts)
		.where(mineAnd(coachDrafts, eq(coachDrafts.conversationId, conversationId)))
		.all();
}

/** The system prompt's text, whether it was sent as a string or as parts. */
function systemText(m: ChatMessage): string {
	const c = m.content;
	if (c == null) return "";
	return typeof c === "string" ? c : c.map((p) => p.text).join("\n");
}
