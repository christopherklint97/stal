// Single-owner access control. Tailscale Serve proxies the tailnet to this app and adds the
// caller's identity in `Tailscale-User-Login`; only the owner (OWNER_LOGIN) gets in.
//
// The header is only as trustworthy as the path it came in on. Serve strips any client-sent
// copy, but any process on the same host can reach 127.0.0.1 and set it itself. With
// AUTH_TRANSPORT=socket, Serve talks to a Unix socket (mode 0600, see socket-proxy.ts) and the
// proxy marks those requests with a per-process secret; requests without the mark get 401,
// so local processes can't forge the header over TCP. See README "Security".
//
// Every write also needs an Origin equal to PUBLIC_URL (CSRF): a page on another origin can't
// make the owner's browser post here, even though the identity header would be added.
import { timingSafeEqual } from "node:crypto";
import { env, isProd } from "./env.ts";

export const IDENTITY_HEADER = "tailscale-user-login";
export const SOCKET_MARK_HEADER = "x-stal-socket";

/** Never leaves the process: the socket proxy adds it, the gate checks it. */
export const socketSecret = crypto.randomUUID();

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Paths open without identity: the container health check, which only says "up". */
const PUBLIC_PATHS = new Set(["/api/health"]);

export type AuthConfig = {
	owner: string | undefined;
	transport: "socket" | "tcp";
	publicOrigin: string;
	/** Development only: identity to assume when the header is missing. */
	devLogin: string | undefined;
	secret: string;
};

export function authConfig(): AuthConfig {
	return {
		owner: env.OWNER_LOGIN ?? (isProd ? undefined : env.DEV_LOGIN),
		transport: env.AUTH_TRANSPORT,
		publicOrigin: new URL(env.PUBLIC_URL).origin,
		devLogin: isProd ? undefined : env.DEV_LOGIN,
		secret: socketSecret,
	};
}

function sameSecret(a: string | null, b: string): boolean {
	if (!a || a.length !== b.length) return false;
	return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function deny(status: 401 | 403, error: string): Response {
	return Response.json(
		{ error },
		{ status, headers: { "cache-control": "no-store" } },
	);
}

/** null = allowed; otherwise the response to send instead. */
export function gate(request: Request, config = authConfig()): Response | null {
	const { pathname } = new URL(request.url);
	if (PUBLIC_PATHS.has(pathname)) return null;

	if (
		config.transport === "socket" &&
		!sameSecret(request.headers.get(SOCKET_MARK_HEADER), config.secret)
	)
		return deny(401, "unauthenticated");

	const login =
		request.headers.get(IDENTITY_HEADER)?.trim() || config.devLogin || "";
	if (!config.owner || login.toLowerCase() !== config.owner.toLowerCase())
		return deny(401, "unauthenticated");

	if (!SAFE_METHODS.has(request.method.toUpperCase())) {
		if (request.headers.get("origin") !== config.publicOrigin)
			return deny(403, "bad_origin");
		const site = request.headers.get("sec-fetch-site");
		if (site && site !== "same-origin") return deny(403, "bad_origin");
	}
	return null;
}
