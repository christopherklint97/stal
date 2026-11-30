// AI coach: conversations, drafts the owner applies or rejects, weekly reviews, model-call
// accounting and pain flags. The model never writes the plan: it proposes drafts, the engine
// validates them (src/engine/validate.ts), and only the owner's tap applies one.
import {
	index,
	integer,
	real,
	sqliteTable,
	text,
} from "drizzle-orm/sqlite-core";
import { bool, createdAt, json, ms } from "./helpers.ts";
import { userId } from "./users.ts";

export const coachConversations = sqliteTable(
	"coach_conversation",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		title: text("title").notNull(),
		createdAt: createdAt(),
		updatedAt: ms("updated_at").notNull(),
		archivedAt: ms("archived_at"),
	},
	(t) => [index("coach_conversation_user_idx").on(t.userId, t.updatedAt)],
);

export type StoredToolCall = { id: string; name: string; arguments: string };

export const coachMessages = sqliteTable(
	"coach_message",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => coachConversations.id, { onDelete: "cascade" }),
		/** user | assistant | tool */
		role: text("role").notNull(),
		content: text("content").notNull().default(""),
		toolCalls: json<StoredToolCall[]>("tool_calls"),
		toolCallId: text("tool_call_id"),
		toolName: text("tool_name"),
		toolResult: json<unknown>("tool_result"),
		/** red_flag: the fixed safety reply, sent without calling the model. */
		kind: text("kind").notNull().default("chat"),
		/** Numbers in the answer that no tool result or context backs up ("check this"). */
		ungrounded: json<string[]>("ungrounded"),
		createdAt: ms("created_at").notNull(),
	},
	(t) => [
		index("coach_message_conversation_idx").on(t.conversationId, t.createdAt),
	],
);

export const coachDrafts = sqliteTable(
	"coach_draft",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		conversationId: text("conversation_id").references(
			() => coachConversations.id,
			{ onDelete: "set null" },
		),
		/** coach (proposed in chat) | engine (a plateau fix the owner asked for). */
		source: text("source").notNull(),
		/** new_routine | tweak_exercise | swap_exercise | days_per_week */
		kind: text("kind").notNull(),
		payload: json<Record<string, unknown>>("payload").notNull(),
		rationale: text("rationale").notNull().default(""),
		/** pending | applied | rejected | blocked (failed validation) | expired */
		status: text("status").notNull(),
		/** The engine's verdict: { ok, violations[], warnings[], changes[] }. */
		validation: json<Record<string, unknown>>("validation").notNull(),
		createdAt: createdAt(),
		decidedAt: ms("decided_at"),
	},
	(t) => [
		index("coach_draft_status_idx").on(t.status, t.createdAt),
		index("coach_draft_user_idx").on(t.userId, t.status),
	],
);

export const coachReviews = sqliteTable(
	"coach_review",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		/** YYYY-MM-DD, Monday of the reviewed week. */
		weekStart: text("week_start").notNull(),
		/** The engine's numbers the text explains (src/engine/review.ts). */
		facts: json<Record<string, unknown>>("facts").notNull(),
		/** { improved[], stalled[], focus[] } from the model; null when the coach is off. */
		narrative: json<Record<string, unknown>>("narrative"),
		model: text("model"),
		/** manual | scheduled */
		trigger: text("trigger").notNull().default("manual"),
		createdAt: createdAt(),
	},
	(t) => [index("coach_review_user_idx").on(t.userId, t.weekStart)],
);

/** Every model call, for the monthly spend cap and token accounting. */
export const aiCalls = sqliteTable(
	"ai_call",
	{
		userId: userId(),
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		task: text("task").notNull(),
		model: text("model").notNull(),
		promptTokens: integer("prompt_tokens"),
		cachedTokens: integer("cached_tokens"),
		completionTokens: integer("completion_tokens"),
		costUsd: real("cost_usd"),
		durationMs: integer("duration_ms"),
		ok: bool("ok").notNull(),
		error: text("error"),
		createdAt: createdAt(),
	},
	(t) => [
		index("ai_call_created_idx").on(t.createdAt),
		index("ai_call_user_created_idx").on(t.userId, t.createdAt),
	],
);

/**
 * Body regions the engine protects (02 §7.3, §8.8): "red" after a red-flag message (blocked
 * until the owner confirms an assessment, or 7 days without symptoms), "amber" after a milder
 * pain mention (no added load or volume). Neither the coach nor a draft can override one.
 */
export const painFlags = sqliteTable(
	"pain_flag",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		region: text("region").notNull(),
		/** red | amber */
		level: text("level").notNull(),
		/** The rule that raised it (src/engine/red-flags.ts). */
		rule: text("rule").notNull(),
		note: text("note").notNull().default(""),
		createdAt: createdAt(),
		expiresAt: ms("expires_at"),
		clearedAt: ms("cleared_at"),
	},
	(t) => [
		index("pain_flag_region_idx").on(t.region, t.clearedAt),
		index("pain_flag_user_idx").on(t.userId, t.clearedAt),
	],
);
