// OpenRouter access for the coach (OpenAI-compatible chat completions over fetch). Every model
// call goes through `chat()` so the key check, the monthly spend cap and token accounting are
// enforced in one place. The key never leaves the server.
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { aiCalls, appSettings } from "#/db/schema/index.ts";
import { coachFixtures, env } from "../env.ts";

export type ToolCall = {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
};

type TextPart = {
	type: "text";
	text: string;
	cache_control?: { type: "ephemeral" };
};

export type ChatMessage =
	| { role: "system"; content: string | TextPart[] }
	| { role: "user"; content: string | TextPart[] }
	| { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
	| { role: "tool"; content: string | TextPart[]; tool_call_id: string };

export type ToolSpec = {
	type: "function";
	function: {
		name: string;
		description: string;
		parameters: Record<string, unknown>;
	};
};

export type Usage = {
	prompt_tokens?: number;
	completion_tokens?: number;
	cost?: number;
	prompt_tokens_details?: { cached_tokens?: number };
};

export type ChatRequest = {
	task: string;
	model: string;
	messages: ChatMessage[];
	tools?: ToolSpec[];
	/** Ask for a JSON object reply (weekly review narrative). */
	json?: boolean;
};

export type ChatResponse = {
	message: { content: string | null; tool_calls?: ToolCall[] };
	usage?: Usage;
};

/** The transport, injectable so tests and fixtures never touch the network. */
export type ChatFn = (req: ChatRequest) => Promise<ChatResponse>;

export class CoachUnavailable extends Error {
	constructor(
		readonly reason: "no_key" | "cap_reached",
		message: string,
	) {
		super(message);
	}
}

export const coachEnabled = () =>
	Boolean(env.OPENROUTER_API_KEY) || coachFixtures;

// --- settings and spend -------------------------------------------------------------------

export type CoachSettings = {
	monthlyCapUsd: number;
	weeklyReviewAuto: boolean;
};
const KEY = "coach";

export function coachSettings(): CoachSettings {
	const row = db
		.select()
		.from(appSettings)
		.where(eq(appSettings.key, KEY))
		.get();
	const v = (row?.value ?? {}) as Partial<CoachSettings>;
	return {
		monthlyCapUsd:
			typeof v.monthlyCapUsd === "number" && v.monthlyCapUsd >= 0
				? v.monthlyCapUsd
				: env.COACH_MONTHLY_CAP_USD,
		weeklyReviewAuto: v.weeklyReviewAuto === true,
	};
}

export function saveCoachSettings(
	input: Partial<CoachSettings>,
): CoachSettings {
	const value = { ...coachSettings(), ...input };
	db.insert(appSettings)
		.values({ key: KEY, value })
		.onConflictDoUpdate({ target: appSettings.key, set: { value } })
		.run();
	return value;
}

/** Start of the current UTC month, ms. */
export const monthStart = (now = new Date()) =>
	Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

export type Spend = {
	costUsd: number;
	calls: number;
	promptTokens: number;
	cachedTokens: number;
	completionTokens: number;
	capUsd: number;
};

export function monthSpend(now = new Date()): Spend {
	const r = db
		.select({
			cost: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)`,
			calls: sql<number>`count(*)`,
			prompt: sql<number>`coalesce(sum(${aiCalls.promptTokens}), 0)`,
			cached: sql<number>`coalesce(sum(${aiCalls.cachedTokens}), 0)`,
			completion: sql<number>`coalesce(sum(${aiCalls.completionTokens}), 0)`,
		})
		.from(aiCalls)
		.where(and(gte(aiCalls.createdAt, monthStart(now))))
		.get();
	return {
		costUsd: r?.cost ?? 0,
		calls: r?.calls ?? 0,
		promptTokens: r?.prompt ?? 0,
		cachedTokens: r?.cached ?? 0,
		completionTokens: r?.completion ?? 0,
		capUsd: coachSettings().monthlyCapUsd,
	};
}

function logCall(
	task: string,
	model: string,
	started: number,
	usage: Usage | undefined,
	error?: unknown,
) {
	db.insert(aiCalls)
		.values({
			task,
			model,
			promptTokens: usage?.prompt_tokens,
			cachedTokens: usage?.prompt_tokens_details?.cached_tokens,
			completionTokens: usage?.completion_tokens,
			costUsd: usage?.cost,
			durationMs: Date.now() - started,
			ok: !error,
			error: error
				? String((error as Error).message ?? error).slice(0, 500)
				: null,
		})
		.run();
}

// --- prompt caching -----------------------------------------------------------------------

/**
 * Anthropic models need explicit cache breakpoints (OpenRouter passes `cache_control` through):
 * one on the system prompt (tools render before it, so they are cached too) and one on the last
 * message, so each tool round reuses everything sent so far.
 */
export function withPromptCache(
	model: string,
	messages: ChatMessage[],
): ChatMessage[] {
	if (!model.startsWith("anthropic/")) return messages;
	const mark = (c: string | TextPart[]): TextPart[] => {
		const parts: TextPart[] =
			typeof c === "string" ? [{ type: "text", text: c }] : [...c];
		const i = parts.length - 1;
		if (i >= 0)
			parts[i] = { ...parts[i], cache_control: { type: "ephemeral" } };
		return parts;
	};
	const out = [...messages];
	if (out[0]?.role === "system")
		out[0] = { ...out[0], content: mark(out[0].content) };
	for (let i = out.length - 1; i > 0; i--) {
		const m = out[i];
		if (m.role === "user" || m.role === "tool") {
			out[i] = { ...m, content: mark(m.content) } as ChatMessage;
			break;
		}
	}
	return out;
}

// --- transport ----------------------------------------------------------------------------

/**
 * `require_parameters` skips providers that would silently drop a parameter; no `temperature`
 * because the configured Claude models don't accept it. `data_collection: "deny"` keeps
 * requests away from providers that store or train on prompts.
 */
const routing = {
	provider: { require_parameters: true, data_collection: "deny" },
	usage: { include: true },
};

export const openRouterChat: ChatFn = async (req) => {
	if (!env.OPENROUTER_API_KEY)
		throw new CoachUnavailable(
			"no_key",
			"Add OPENROUTER_API_KEY to enable the coach.",
		);
	const res = await fetch(`${env.OPENROUTER_BASE_URL}/chat/completions`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
			"content-type": "application/json",
			"HTTP-Referer": env.PUBLIC_URL,
			"X-Title": "Stal",
		},
		body: JSON.stringify({
			model: req.model,
			messages: withPromptCache(req.model, req.messages),
			...(req.tools?.length ? { tools: req.tools } : {}),
			...(req.json ? { response_format: { type: "json_object" } } : {}),
			max_tokens: 1500,
			...routing,
		}),
		signal: AbortSignal.timeout(90_000),
	});
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(`OpenRouter ${res.status}: ${body.slice(0, 300)}`);
	}
	const data = (await res.json()) as {
		choices?: { message?: ChatResponse["message"] }[];
		usage?: Usage;
	};
	const message = data.choices?.[0]?.message;
	if (!message) throw new Error("OpenRouter returned no message");
	return { message, usage: data.usage };
};

/** One model call: key and cap checks, then the transport, then accounting. */
export async function chat(
	req: ChatRequest,
	transport: ChatFn,
): Promise<ChatResponse> {
	const spend = monthSpend();
	if (spend.costUsd >= spend.capUsd)
		throw new CoachUnavailable(
			"cap_reached",
			`This month's coach budget ($${spend.capUsd.toFixed(2)}) is used up. Raise it in Settings or wait for next month.`,
		);
	const started = Date.now();
	try {
		const res = await transport(req);
		logCall(req.task, req.model, started, res.usage);
		return res;
	} catch (err) {
		if (!(err instanceof CoachUnavailable))
			logCall(req.task, req.model, started, undefined, err);
		throw err;
	}
}

export const models = () => ({
	chat: env.COACH_MODEL_CHAT,
	light: env.COACH_MODEL_LIGHT,
});
