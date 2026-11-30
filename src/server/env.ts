import { z } from "zod";

const optional = z
	.string()
	.optional()
	.transform((v) => (v ? v : undefined));

const schema = z.object({
	NODE_ENV: z.string().default("development"),
	DATABASE_URL: z.string().default("dev.db"),
	DATA_DIR: z.string().default("data"),
	/** The URL the phone opens (Tailscale Serve), e.g. https://<machine>.<tailnet>.ts.net:8449. */
	PUBLIC_URL: z.string().url().default("http://127.0.0.1:3290"),
	/**
	 * The single owner: the `Tailscale-User-Login` value Tailscale Serve adds for them
	 * (their tailnet login, usually an email address). Required in production.
	 */
	OWNER_LOGIN: optional,
	/**
	 * Where the identity header is trusted:
	 * - "socket" (recommended): only on requests that arrive through the Unix socket at
	 *   AUTH_SOCKET_PATH, which Tailscale Serve proxies to. The TCP port then serves only
	 *   /api/health, so other processes on the host can't forge the header over TCP.
	 * - "tcp": on the TCP port (bound to 127.0.0.1). Any local process can forge the header.
	 */
	AUTH_TRANSPORT: z.enum(["socket", "tcp"]).default("tcp"),
	AUTH_SOCKET_PATH: z.string().default("/run/stal/stal.sock"),
	/**
	 * Development only: treat requests without the header as this login, so `bun run dev`
	 * works without Tailscale. Ignored in production.
	 */
	DEV_LOGIN: optional,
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
	/** Default monthly spend cap in USD (changeable in Settings). */
	COACH_MONTHLY_CAP_USD: z.coerce.number().min(0).max(1000).default(5),
	/**
	 * Garmin Connect Personal API key (Garmin Connect → Settings → Personal API). Read from the
	 * environment only; never stored or logged. Without it, runs come in by FIT upload.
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

if (isProd && !env.OWNER_LOGIN) {
	throw new Error("OWNER_LOGIN must be set in production");
}
