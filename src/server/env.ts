import { z } from "zod";

const optional = z
	.string()
	.optional()
	.transform((v) => (v ? v : undefined));

const schema = z.object({
	NODE_ENV: z.string().default("development"),
	DATABASE_URL: z.string().default("dev.db"),
	DATA_DIR: z.string().default("data"),
	/**
	 * The public URL people open, e.g. https://stal.example.com. Writes must carry this Origin
	 * (CSRF), and https here turns on Secure, `__Host-` cookies and HSTS. Required in production.
	 */
	PUBLIC_URL: z.string().url().default("http://127.0.0.1:3290"),
	VAPID_PUBLIC_KEY: optional,
	VAPID_PRIVATE_KEY: optional,
	/** Contact for the push services, e.g. mailto:you@example.com. */
	VAPID_SUBJECT: z.string().default("mailto:owner@localhost"),
	/** AI coach (OpenRouter). Without a key the coach screens explain how to enable it. */
	OPENROUTER_API_KEY: optional,
	OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
	/** Chat model (tool use). */
	COACH_MODEL_CHAT: z.string().default("anthropic/claude-sonnet-5.5"),
	/** Cheap model for summaries (weekly review narrative). */
	COACH_MODEL_LIGHT: z.string().default("anthropic/claude-haiku-5.5"),
	/** Default monthly spend cap per user in USD (each user can change theirs in Settings). */
	COACH_MONTHLY_CAP_USD: z.coerce.number().min(0).max(1000).default(5),
	/** Hard monthly cap in USD for all users together; no user's setting can exceed it. */
	COACH_GLOBAL_MONTHLY_CAP_USD: z.coerce.number().min(0).max(1000).default(10),
	/**
	 * Garmin Connect Personal API key (Garmin Connect → Settings → Personal API). Read from the
	 * environment only; never stored, logged or returned by the API. It belongs to the owner
	 * account: only the owner's runs and health data are pulled with it. Other users upload FIT
	 * files or log runs by hand.
	 */
	GARMIN_API_KEY: optional,
	GARMIN_API_BASE_URL: z
		.string()
		.url()
		.default("https://personal.connectapi.garmin.com"),
	/**
	 * Development only: a scripted model that answers without a key (screenshots, demos).
	 * Ignored in production.
	 */
	COACH_FIXTURES: optional,
});

export const env = schema.parse(process.env);
export const isProd = env.NODE_ENV === "production";
export const coachFixtures = !isProd && env.COACH_FIXTURES === "1";

if (isProd && !process.env.PUBLIC_URL) {
	throw new Error("PUBLIC_URL must be set in production");
}
