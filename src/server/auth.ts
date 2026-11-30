// Login: username + password (scrypt), server-side sessions, a default-deny gate and a
// failed-login limiter. There is no sign-up; accounts come from scripts/user.ts.
//
// - Passwords: `scrypt$<salt b64>$<key b64>` (N=2^15, r=8, p=1, 64-byte key). Unknown users
//   still cost one scrypt run against a dummy hash, so timing doesn't reveal which names exist.
// - Sessions: the cookie holds 32 random bytes; the database stores only their SHA-256, so a
//   copy of the database (or a backup) can't be used to sign in. Sessions last 90 days from the
//   last use (sliding). Logout deletes the row; a password change deletes every other session
//   of that user (scripts/user.ts deletes all of them).
// - Cookie: HttpOnly, SameSite=Lax, Secure and `__Host-` prefixed when PUBLIC_URL is https.
// - Writes (POST/PUT/PATCH/DELETE, login included) need Origin == PUBLIC_URL (CSRF).
// - Client IP for the limiter: `CF-Connecting-IP` only when the TCP peer is loopback (cloudflared
//   on the same host); anything else uses the peer address, so the header can't be forged from
//   outside.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt, ne } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { authSessions, users } from "#/db/schema/index.ts";
import { pickLocale } from "#/i18n/locale.ts";
import { type RequestUser, toRequestUser } from "./context.ts";
import { env } from "./env.ts";
import {
	hashPassword,
	MAX_PASSWORD,
	normalizeUsername,
	verifyPassword,
} from "./password.ts";

// ------------------------------------------------------------------ passwords

export {
	hashPassword,
	MAX_PASSWORD,
	MIN_PASSWORD,
	normalizeUsername,
	passwordProblem,
	USERNAME_RE,
	verifyPassword,
} from "./password.ts";

/**
 * The user for a username + password, or null. Always runs one scrypt check, whether or not
 * the user exists or has a password, and compares in constant time.
 */
export async function checkCredentials(
	username: string,
	password: string,
): Promise<typeof users.$inferSelect | null> {
	const row =
		username.length <= 64
			? db
					.select()
					.from(users)
					.where(eq(users.username, normalizeUsername(username)))
					.get()
			: undefined;
	const ok = await verifyPassword(
		password.slice(0, MAX_PASSWORD),
		row?.passwordHash,
	);
	return ok && row?.passwordHash ? row : null;
}

// ------------------------------------------------------------------- sessions

export const SESSION_TTL_MS = 90 * 86_400_000;
/** Extend the expiry (and re-send the cookie) at most once a day. */
const SLIDE_AFTER_MS = 86_400_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const secureCookies = () =>
	new URL(env.PUBLIC_URL).protocol === "https:";
export const cookieName = () =>
	secureCookies() ? "__Host-stal_session" : "stal_session";

export function sessionCookie(token: string, maxAgeMs = SESSION_TTL_MS) {
	return [
		`${cookieName()}=${token}`,
		"Path=/",
		`Max-Age=${Math.floor(maxAgeMs / 1000)}`,
		"HttpOnly",
		"SameSite=Lax",
		...(secureCookies() ? ["Secure"] : []),
	].join("; ");
}

export const clearedCookie = () => sessionCookie("", 0);

export function createSession(
	userId: string,
	userAgent: string | null,
	now = Date.now(),
): string {
	const token = randomBytes(32).toString("base64url");
	db.insert(authSessions)
		.values({
			id: sha256(token),
			userId,
			createdAt: now,
			lastUsedAt: now,
			expiresAt: now + SESSION_TTL_MS,
			userAgent: userAgent?.slice(0, 200) ?? null,
		})
		.run();
	// Housekeeping: drop expired sessions now and then.
	db.delete(authSessions).where(lt(authSessions.expiresAt, now)).run();
	return token;
}

export function cookieValue(request: Request, name = cookieName()) {
	const header = request.headers.get("cookie");
	if (!header) return null;
	for (const part of header.split(";")) {
		const i = part.indexOf("=");
		if (i > 0 && part.slice(0, i).trim() === name) {
			const v = part.slice(i + 1).trim();
			return v || null;
		}
	}
	return null;
}

export type Authenticated = {
	user: RequestUser;
	/** A refreshed cookie to send back (sliding expiry), if due. */
	refresh: string | null;
};

/** The signed-in user for a request, or null. */
export function authenticate(
	request: Request,
	now = Date.now(),
): Authenticated | null {
	const token = cookieValue(request);
	if (!token || token.length > 100) return null;
	const id = sha256(token);
	const row = db
		.select({ session: authSessions, user: users })
		.from(authSessions)
		.innerJoin(users, eq(users.id, authSessions.userId))
		.where(and(eq(authSessions.id, id), gt(authSessions.expiresAt, now)))
		.get();
	if (!row?.user.passwordHash) return null;
	let refresh: string | null = null;
	if (now - row.session.lastUsedAt > SLIDE_AFTER_MS) {
		db.update(authSessions)
			.set({ lastUsedAt: now, expiresAt: now + SESSION_TTL_MS })
			.where(eq(authSessions.id, id))
			.run();
		refresh = sessionCookie(token);
	}
	const fallback = pickLocale(request.headers.get("accept-language"));
	return { user: toRequestUser(row.user, fallback, id), refresh };
}

export function revokeSession(sessionId: string): void {
	db.delete(authSessions).where(eq(authSessions.id, sessionId)).run();
}

/** Revoke every session of a user, except `keep` (the one changing the password). */
export function revokeUserSessions(userId: string, keep?: string): number {
	return db
		.delete(authSessions)
		.where(
			keep
				? and(eq(authSessions.userId, userId), ne(authSessions.id, keep))
				: eq(authSessions.userId, userId),
		)
		.returning({ id: authSessions.id })
		.all().length;
}

/** Set a new password and sign out the user's other devices. */
export async function setPassword(
	userId: string,
	password: string,
	keepSession?: string,
): Promise<number> {
	const now = Date.now();
	db.update(users)
		.set({
			passwordHash: await hashPassword(password),
			passwordChangedAt: now,
			updatedAt: now,
		})
		.where(eq(users.id, userId))
		.run();
	return revokeUserSessions(userId, keepSession);
}

// ------------------------------------------------------------- rate limiting

export type LimitResult = { ok: boolean; retryAfterS: number };

type Window = { max: number; ms: number };

/**
 * Failed logins per client IP, per username and across everything. Once a limit is hit,
 * attempts are refused (429) without checking the password, so guessing can't continue.
 * A success clears the IP's and the username's counters. In memory: a restart forgets.
 */
export class LoginLimiter {
	private byIp = new Map<string, number[]>();
	private byUser = new Map<string, number[]>();
	private all: number[] = [];

	constructor(
		readonly opts: { ip: Window; user: Window; global: Window } = {
			ip: { max: 10, ms: 15 * 60_000 },
			user: { max: 10, ms: 15 * 60_000 },
			global: { max: 100, ms: 60 * 60_000 },
		},
	) {}

	private static wait(ts: number[] | undefined, w: Window, now: number) {
		const recent = (ts ?? []).filter((t) => t > now - w.ms);
		if (recent.length < w.max) return 0;
		return (recent[recent.length - w.max] as number) + w.ms - now;
	}

	private prune(now: number) {
		const keep = (m: Map<string, number[]>, w: Window) => {
			for (const [k, ts] of m) {
				const kept = ts.filter((t) => t > now - w.ms);
				if (kept.length) m.set(k, kept);
				else m.delete(k);
			}
		};
		keep(this.byIp, this.opts.ip);
		keep(this.byUser, this.opts.user);
		this.all = this.all.filter((t) => t > now - this.opts.global.ms);
	}

	check(ip: string, username: string, now = Date.now()): LimitResult {
		this.prune(now);
		const user = normalizeUsername(username);
		const wait = Math.max(
			LoginLimiter.wait(this.byIp.get(ip), this.opts.ip, now),
			LoginLimiter.wait(this.byUser.get(user), this.opts.user, now),
			LoginLimiter.wait(this.all, this.opts.global, now),
		);
		return { ok: wait <= 0, retryAfterS: Math.max(1, Math.ceil(wait / 1000)) };
	}

	fail(ip: string, username: string, now = Date.now()) {
		const user = normalizeUsername(username);
		this.byIp.set(ip, [...(this.byIp.get(ip) ?? []), now]);
		this.byUser.set(user, [...(this.byUser.get(user) ?? []), now]);
		this.all.push(now);
	}

	succeed(ip: string, username: string) {
		this.byIp.delete(ip);
		this.byUser.delete(normalizeUsername(username));
	}
}

export const loginLimiter = new LoginLimiter();
/** Wrong current password on "change password": per user, same shape. */
export const passwordLimiter = new LoginLimiter({
	ip: { max: 10, ms: 15 * 60_000 },
	user: { max: 5, ms: 15 * 60_000 },
	global: { max: 100, ms: 60 * 60_000 },
});

export function isLoopback(address: string | null | undefined): boolean {
	if (!address) return false;
	return (
		address === "::1" ||
		address.startsWith("127.") ||
		address.startsWith("::ffff:127.")
	);
}

/** The TCP peer, as the Bun server reports it (srvx sets `request.ip`). */
export function peerAddress(request: Request): string | null {
	const ip = (request as Request & { ip?: unknown }).ip;
	return typeof ip === "string" && ip ? ip : null;
}

/** The client's address for rate limiting. */
export function clientIp(request: Request, peer = peerAddress(request)) {
	if (isLoopback(peer)) {
		const cf = request.headers.get("cf-connecting-ip")?.trim();
		if (cf && cf.length <= 64 && /^[0-9a-fA-F:.]+$/.test(cf)) return cf;
	}
	return peer ?? "unknown";
}

// ----------------------------------------------------------------------- gate

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Reachable without a session: the login page, the health check and static files. */
const PUBLIC_EXACT = new Set([
	"/login",
	"/api/health",
	"/sw.js",
	"/manifest.webmanifest",
	"/offline.html",
	"/favicon.svg",
	"/favicon.ico",
	"/apple-touch-icon.png",
	"/icon-192.png",
	"/icon-512.png",
	"/icon-512-maskable.png",
	"/badge.png",
	"/robots.txt",
]);

export function isPublicPath(method: string, pathname: string): boolean {
	const m = method.toUpperCase();
	if (pathname === "/login") return m === "GET" || m === "HEAD" || m === "POST";
	if (!(m === "GET" || m === "HEAD")) return false;
	// Hashed build files carry no data (an old build's are served from the archive).
	return PUBLIC_EXACT.has(pathname) || pathname.startsWith("/assets/");
}

export const publicOrigin = () => new URL(env.PUBLIC_URL).origin;

/** Writes must come from our own pages. */
export function badOrigin(request: Request): boolean {
	if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
	if (request.headers.get("origin") !== publicOrigin()) return true;
	const site = request.headers.get("sec-fetch-site");
	return Boolean(site && site !== "same-origin");
}

function deny(status: 401 | 403, error: string): Response {
	return Response.json(
		{ error },
		{ status, headers: { "cache-control": "no-store" } },
	);
}

/** A page load (not fetch/XHR/asset): send it to the login page instead of a 401. */
export function wantsLoginRedirect(request: Request, pathname: string) {
	const m = request.method.toUpperCase();
	if (m !== "GET" && m !== "HEAD") return false;
	if (pathname.startsWith("/api/")) return false;
	const dest = request.headers.get("sec-fetch-dest");
	return !dest || dest === "document";
}

/**
 * First path segments of the app's pages (src/routes), the only places "next" may point to.
 * auth.test.ts checks this list against the route files.
 */
export const APP_SECTIONS = new Set([
	"coach",
	"exercises",
	"history",
	"programme",
	"routines",
	"run",
	"settings",
	"workout",
]);

/**
 * A page of this app to go back to after login; anything else becomes "/". The raw value and
 * the URL-normalised path are both checked: `/.//x` and `/..//x` normalise to `//x`, which a
 * browser reads as another host.
 */
export function safeRedirect(target: string | null | undefined): string {
	if (!target || target.length > 2000) return "/";
	if (!target.startsWith("/") || target.startsWith("//")) return "/";
	for (const ch of target) {
		const c = ch.charCodeAt(0);
		if (ch === "\\" || c < 0x20 || c === 0x7f) return "/";
	}
	try {
		const base = "http://same.invalid";
		const u = new URL(target, base);
		if (u.origin !== base) return "/";
		const path = u.pathname;
		if (path.includes("//") || path.includes("\\") || /%(2f|5c)/i.test(path))
			return "/";
		const section = path.split("/")[1] ?? "";
		if (section !== "" && !APP_SECTIONS.has(section)) return "/";
		const out = path + u.search + u.hash;
		return out.startsWith("/") && !out.startsWith("//") ? out : "/";
	} catch {
		return "/";
	}
}

export type GateResult =
	| { kind: "public" }
	| { kind: "user"; auth: Authenticated }
	| { kind: "deny"; response: Response };

/** Default deny: everything needs a session except `isPublicPath`. */
export function gate(request: Request): GateResult {
	const url = new URL(request.url);
	if (badOrigin(request))
		return { kind: "deny", response: deny(403, "bad_origin") };
	if (isPublicPath(request.method, url.pathname)) return { kind: "public" };
	const auth = authenticate(request);
	if (auth) return { kind: "user", auth };
	if (wantsLoginRedirect(request, url.pathname)) {
		const back = safeRedirect(url.pathname + url.search);
		return {
			kind: "deny",
			response: new Response(null, {
				status: 303,
				headers: {
					location:
						back === "/" ? "/login" : `/login?next=${encodeURIComponent(back)}`,
					"cache-control": "no-store",
				},
			}),
		};
	}
	return { kind: "deny", response: deny(401, "unauthenticated") };
}
