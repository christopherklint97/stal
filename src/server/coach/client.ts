// OpenRouter access for the coach (OpenAI-compatible chat completions over fetch). Every model
// call goes through `chat()` so the key check, the monthly spend cap and token accounting are
// enforced in one place. The key never leaves the server.
//
// Spend: before a call, its worst-case cost is reserved as an `ai_call` row (owned by the user)
// inside a write transaction, so concurrent calls see each other and can't both slip under a
// cap. Two caps apply: the user's own monthly cap and a global one across every user (the
// OpenRouter key is shared); a user's cap never exceeds the global one. After the
// call the row is settled to OpenRouter's reported cost, or an estimate from tokens and list
// prices when the cost is missing; a timeout or abort after sending keeps the reservation.
import { eq, gte, type SQL, sql } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { aiCalls, userSettings } from "#/db/schema/index.ts";
import { tr } from "#/i18n/locale.ts";
import { mineAnd, owned, uid } from "../context.ts";
import { coachFixtures, env } from "../env.ts";

export type ToolCall = {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
};

export type TextPart = {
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

/** Shown when the server has no OpenRouter key. */
export const noKeyMessage = () =>
	tr({
		en: "The coach isn't set up on this server yet (no OPENROUTER_API_KEY).",
		sv: "Coachen är inte konfigurerad på den här servern än (OPENROUTER_API_KEY saknas).",
	});

/** The fallback when the model returns nothing usable. */
export const emptyAnswerMessage = () =>
	tr({
		en: "Sorry, I couldn't put an answer together. Try asking again.",
		sv: "Förlåt, jag fick inte ihop något svar. Försök fråga igen.",
	});

/** The coach's upstream failed (network, provider error). */
export const unreachableMessage = () =>
	tr({
		en: "The coach couldn't be reached. Try again in a moment.",
		sv: "Det gick inte att nå coachen. Försök igen om en stund.",
	});

// --- settings and spend -------------------------------------------------------------------

export type CoachSettings = {
	monthlyCapUsd: number;
	weeklyReviewAuto: boolean;
};
const KEY = "coach";

/** A user's cap: their own setting (or the default), never above the global cap. */
const clampCap = (usd: number) =>
	Math.max(0, Math.min(usd, env.COACH_GLOBAL_MONTHLY_CAP_USD));

/** The current user's coach settings (`user_setting` key "coach"). */
export function coachSettings(): CoachSettings {
	const row = db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, KEY)))
		.get();
	const v = (row?.value ?? {}) as Partial<CoachSettings>;
	return {
		monthlyCapUsd: clampCap(
			typeof v.monthlyCapUsd === "number" && v.monthlyCapUsd >= 0
				? v.monthlyCapUsd
				: env.COACH_MONTHLY_CAP_USD,
		),
		weeklyReviewAuto: v.weeklyReviewAuto === true,
	};
}

export function saveCoachSettings(
	input: Partial<CoachSettings>,
): CoachSettings {
	const merged = { ...coachSettings(), ...input };
	const value: CoachSettings = {
		monthlyCapUsd: clampCap(merged.monthlyCapUsd),
		weeklyReviewAuto: merged.weeklyReviewAuto === true,
	};
	db.insert(userSettings)
		.values({ userId: uid(), key: KEY, value })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value },
		})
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
	/** Every user's spend together has reached the global cap (no other numbers are shared). */
	globalCapReached: boolean;
};

function spendWhere(where: SQL) {
	return db
		.select({
			cost: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)`,
			calls: sql<number>`count(*)`,
			prompt: sql<number>`coalesce(sum(${aiCalls.promptTokens}), 0)`,
			cached: sql<number>`coalesce(sum(${aiCalls.cachedTokens}), 0)`,
			completion: sql<number>`coalesce(sum(${aiCalls.completionTokens}), 0)`,
		})
		.from(aiCalls)
		.where(where)
		.get();
}

/** All users' spend this month (only ever compared against the global cap). */
function globalSpendUsd(now = new Date()): number {
	return spendWhere(gte(aiCalls.createdAt, monthStart(now)))?.cost ?? 0;
}

/** The current user's spend this month. */
export function monthSpend(now = new Date()): Spend {
	const r = spendWhere(
		mineAnd(aiCalls, gte(aiCalls.createdAt, monthStart(now))),
	);
	return {
		costUsd: r?.cost ?? 0,
		calls: r?.calls ?? 0,
		promptTokens: r?.prompt ?? 0,
		cachedTokens: r?.cached ?? 0,
		completionTokens: r?.completion ?? 0,
		capUsd: coachSettings().monthlyCapUsd,
		globalCapReached: globalSpendUsd(now) >= env.COACH_GLOBAL_MONTHLY_CAP_USD,
	};
}

// --- cost estimates -----------------------------------------------------------------------

/**
 * Output cap per call, reasoning included; also the output side of the worst-case reservation.
 * Replies are short, but high reasoning needs room or the answer is cut off.
 */
export const MAX_TOKENS = 8000;

/**
 * USD per million tokens: Anthropic list prices, which OpenRouter passes through (Haiku at its
 * long-prompt rate). Only used when OpenRouter's `usage.cost` is missing and for reservations;
 * cache discounts are ignored, so estimates err high.
 */
const PRICES: Record<string, { input: number; output: number }> = {
	"anthropic/claude-sonnet-5.5": { input: 2, output: 10 },
	"anthropic/claude-haiku-5.5": { input: 0.5, output: 2.5 },
};
/** A model without a listed price is priced at the top Claude tier, so it can't dodge the cap. */
const UNKNOWN_PRICE = { input: 10, output: 50 };

export function estimateCost(
	model: string,
	promptTokens: number,
	completionTokens: number,
): number {
	const p = PRICES[model] ?? UNKNOWN_PRICE;
	return (promptTokens * p.input + completionTokens * p.output) / 1e6;
}

/** Worst case for one request: ~3 characters a token (English runs nearer 4) plus a full reply. */
export function requestCostEstimate(req: ChatRequest): number {
	const chars =
		JSON.stringify(req.messages).length +
		(req.tools ? JSON.stringify(req.tools).length : 0);
	return estimateCost(req.model, Math.ceil(chars / 3), MAX_TOKENS);
}

/**
 * Reserve a call's worst-case cost, or refuse it if that would pass the user's monthly cap or
 * the global one.
 */
function reserveCall(req: ChatRequest, reserveUsd: number): string {
	return db.transaction(
		(tx) => {
			const spend = monthSpend();
			if (spend.costUsd + reserveUsd > spend.capUsd)
				throw new CoachUnavailable(
					"cap_reached",
					tr({
						en: `This month's coach budget ($${spend.capUsd.toFixed(2)}) is used up. Raise it in Settings or wait for next month.`,
						sv: `Månadens coachbudget ($${spend.capUsd.toFixed(2)}) är slut. Höj den under Inställningar eller vänta till nästa månad.`,
					}),
				);
			if (globalSpendUsd() + reserveUsd > env.COACH_GLOBAL_MONTHLY_CAP_USD)
				throw new CoachUnavailable(
					"cap_reached",
					tr({
						en: "The coach has used up this month's shared budget. It's back next month.",
						sv: "Coachen har förbrukat månadens gemensamma budget. Den är tillbaka nästa månad.",
					}),
				);
			const id = crypto.randomUUID();
			tx.insert(aiCalls)
				.values({
					id,
					userId: uid(),
					task: req.task,
					model: req.model,
					costUsd: reserveUsd,
					ok: false,
					error: "in progress",
				})
				.run();
			return id;
		},
		{ behavior: "immediate" },
	);
}

function settleCall(
	id: string,
	started: number,
	result: { usage?: Usage; costUsd: number; error?: unknown },
) {
	const { usage, error } = result;
	db.update(aiCalls)
		.set({
			promptTokens: usage?.prompt_tokens,
			cachedTokens: usage?.prompt_tokens_details?.cached_tokens,
			completionTokens: usage?.completion_tokens,
			costUsd: result.costUsd,
			durationMs: Date.now() - started,
			ok: !error,
			error: error
				? String((error as Error).message ?? error).slice(0, 500)
				: null,
		})
		.where(owned(aiCalls, id))
		.run();
}

/** A timeout or abort may land after the provider started billing. */
const mayHaveBilled = (err: unknown) =>
	err instanceof Error &&
	(err.name === "TimeoutError" || err.name === "AbortError");

// --- prompt caching -----------------------------------------------------------------------

/**
 * Anthropic models need explicit cache breakpoints (OpenRouter passes `cache_control` through):
 * one on the system prompt's FIRST part (tools render before it, so they are cached too) and one
 * on the last message, so each tool round reuses everything sent so far. A system prompt given
 * as parts keeps only the static, shared rules in the first part; the user's own context comes
 * after the breakpoint, so the prefix every user shares never carries anyone's data.
 */
export function withPromptCache(
	model: string,
	messages: ChatMessage[],
): ChatMessage[] {
	if (!model.startsWith("anthropic/")) return messages;
	const mark = (c: string | TextPart[], at: "first" | "last"): TextPart[] => {
		const parts: TextPart[] =
			typeof c === "string" ? [{ type: "text", text: c }] : [...c];
		const i = at === "first" ? 0 : parts.length - 1;
		if (parts.length)
			parts[i] = { ...parts[i], cache_control: { type: "ephemeral" } };
		return parts;
	};
	const out = [...messages];
	if (out[0]?.role === "system")
		out[0] = { ...out[0], content: mark(out[0].content, "first") };
	for (let i = out.length - 1; i > 0; i--) {
		const m = out[i];
		if (m.role === "user" || m.role === "tool") {
			out[i] = { ...m, content: mark(m.content, "last") } as ChatMessage;
			break;
		}
	}
	return out;
}

// --- transport ----------------------------------------------------------------------------

/**
 * `require_parameters` skips providers that would silently drop a parameter; no `temperature`
 * because the configured Claude models don't accept it. `data_collection: "deny"` keeps
 * requests away from providers that store or train on prompts. `exclude` keeps the reasoning text
 * out of the response; it is still billed as output and counted in `usage.cost`.
 */
const routing = {
	reasoning: { effort: "high", exclude: true },
	provider: { require_parameters: true, data_collection: "deny" },
	usage: { include: true },
};

export const APP_REFERER = "https://github.com/christopherklint97/stal";

export const openRouterChat: ChatFn = async (req) => {
	if (!env.OPENROUTER_API_KEY)
		throw new CoachUnavailable("no_key", noKeyMessage());
	const res = await fetch(`${env.OPENROUTER_BASE_URL}/chat/completions`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
			"content-type": "application/json",
			// Fixed public attribution; the app's own address stays private.
			"HTTP-Referer": APP_REFERER,
			"X-Title": "Stål",
		},
		body: JSON.stringify({
			model: req.model,
			messages: withPromptCache(req.model, req.messages),
			...(req.tools?.length ? { tools: req.tools } : {}),
			...(req.json ? { response_format: { type: "json_object" } } : {}),
			max_tokens: MAX_TOKENS,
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

/** One model call: reserve against the cap, then the transport, then settle the cost. */
export async function chat(
	req: ChatRequest,
	transport: ChatFn,
): Promise<ChatResponse> {
	const reserve = requestCostEstimate(req);
	const id = reserveCall(req, reserve);
	const started = Date.now();
	try {
		const res = await transport(req);
		const u = res.usage;
		settleCall(id, started, {
			usage: u,
			costUsd:
				u?.cost ??
				(u?.prompt_tokens != null || u?.completion_tokens != null
					? estimateCost(
							req.model,
							u.prompt_tokens ?? 0,
							u.completion_tokens ?? 0,
						)
					: reserve),
		});
		return res;
	} catch (err) {
		if (err instanceof CoachUnavailable)
			db.delete(aiCalls).where(eq(aiCalls.id, id)).run();
		else
			settleCall(id, started, {
				error: err,
				costUsd: mayHaveBilled(err) ? reserve : 0,
			});
		throw err;
	}
}

export const models = () => ({
	chat: env.COACH_MODEL_CHAT,
	light: env.COACH_MODEL_LIGHT,
});
