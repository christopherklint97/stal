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
});

export const env = schema.parse(process.env);
export const isProd = env.NODE_ENV === "production";

if (isProd && !env.OWNER_LOGIN) {
	throw new Error("OWNER_LOGIN must be set in production");
}
