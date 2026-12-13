// Login: username + password (scrypt), server-side sessions, a default-deny gate and
// login rate limits. There is no sign-up; accounts come from scripts/user.ts.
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
//   outside. No peer address at all: sign-in is refused.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt, ne } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { authSessions, loginKnownIps, users } from "#/db/schema/index.ts";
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

/**
 * The unit an address is limited (and remembered) by. IPv4: the address. IPv6: its /64, since
 * one subscriber or host normally gets a whole /64 and can rotate through it at will (privacy
 * addresses do so daily). IPv4-mapped IPv6 counts as the IPv4 address.
 */
export function addressKey(ip: string): string {
	const addr = ip.split("%")[0]?.toLowerCase() ?? "";
	if (!addr.includes(":")) return addr;
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
	if (mapped) return mapped[1] as string;
	const halves = addr.split("::");
	if (halves.length > 2) return addr;
	const part = (s: string | undefined) => (s ? s.split(":") : []);
	const head = part(halves[0]);
	const tail = part(halves[1]);
	// An embedded IPv4 tail (a.b.c.d) takes two groups; it never reaches the /64 prefix.
	const count = (gs: string[]) =>
		gs.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
	const missing = 8 - count(head) - count(tail);
	if (missing < 0 || (halves.length === 1 && missing !== 0)) return addr;
	const groups = [...head, ...Array(missing).fill("0"), ...tail];
	const prefix = groups.slice(0, 4);
	if (!prefix.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return addr;
	return `${prefix.map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export type Attempt =
	| {
			ok: true;
			/** Identifies this attempt for `succeed`. */
			at: number;
			/** Wait this long before checking the password (the global slow-down). */
			delayMs: number;
	  }
	| { ok: false; retryAfterS: number };

type Window = { max: number; ms: number };

/**
 * Login attempts per client IP, per username and across everything.
 *
 * `begin` checks the limits and counts the attempt in one synchronous step, before the
 * password is checked, so parallel requests can't all slip under a limit while their scrypt
 * runs. A success clears the username's counter and takes back its own count from the IP and
 * global ones (so signing in to one account can't reset the IP counter for guesses at others).
 *
 * - Per IP and per username: refused (429) once full.
 * - Per username, from an address the user has signed in from before (`knownIp`): not
 *   applied, so guessing a username from elsewhere doesn't lock its owner out at home.
 * - Global: never refuses; once full, each attempt waits `slowMs` before the password check.
 *
 * In memory: a restart forgets. Limit trips are logged once per window, without passwords.
 */
export class LoginLimiter {
	private byIp = new Map<string, number[]>();
	private byUser = new Map<string, number[]>();
	private all: number[] = [];
	private tripped = new Map<string, number>();
	private seq = 0;

	constructor(
		readonly opts: {
			ip: Window;
			user: Window;
			global: Window;
			slowMs: number;
			name: string;
		} = {
			ip: { max: 10, ms: 15 * 60_000 },
			user: { max: 10, ms: 15 * 60_000 },
			global: { max: 100, ms: 60 * 60_000 },
			slowMs: 1500,
			name: "login",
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
		for (const [k, until] of this.tripped)
			if (until <= now) this.tripped.delete(k);
	}

	/** Log a limit trip once until it clears. No passwords; the username is JSON-escaped. */
	private trip(
		kind: "ip" | "user" | "global",
		ip: string,
		user: string,
		untilMs: number,
		now: number,
	) {
		const key = `${kind}\n${kind === "ip" ? addressKey(ip) : kind === "user" ? user : ""}`;
		if (this.tripped.has(key)) return;
		this.tripped.set(key, now + untilMs);
		console.warn(
			JSON.stringify({
				event: "rate_limit",
				limiter: this.opts.name,
				kind,
				ip,
				username: user.slice(0, 64),
			}),
		);
	}

	/** Check the limits and, if allowed, count this attempt (before the password check). */
	begin(
		ip: string,
		username: string,
		o: { knownIp?: boolean; now?: number } = {},
	): Attempt {
		const now = o.now ?? Date.now();
		this.prune(now);
		const user = normalizeUsername(username);
		const key = addressKey(ip);
		const ipWait = LoginLimiter.wait(this.byIp.get(key), this.opts.ip, now);
		const userWait = o.knownIp
			? 0
			: LoginLimiter.wait(this.byUser.get(user), this.opts.user, now);
		if (ipWait > 0) this.trip("ip", ip, user, ipWait, now);
		if (userWait > 0) this.trip("user", ip, user, userWait, now);
		const wait = Math.max(ipWait, userWait);
		if (wait > 0)
			return { ok: false, retryAfterS: Math.max(1, Math.ceil(wait / 1000)) };
		const globalWait = LoginLimiter.wait(this.all, this.opts.global, now);
		if (globalWait > 0) this.trip("global", ip, user, globalWait, now);
		// Distinct stamps, so `succeed`/`cancel` take back exactly this attempt.
		const at = now + (this.seq++ % 1000) / 1000;
		this.byIp.set(key, [...(this.byIp.get(key) ?? []), at]);
		this.byUser.set(user, [...(this.byUser.get(user) ?? []), at]);
		this.all.push(at);
		return { ok: true, at, delayMs: globalWait > 0 ? this.opts.slowMs : 0 };
	}

	private takeBack(ip: string, user: string, at: number) {
		const drop = (ts: number[] | undefined) => ts?.filter((t) => t !== at);
		const key = addressKey(ip);
		const ipTs = drop(this.byIp.get(key));
		if (ipTs?.length) this.byIp.set(key, ipTs);
		else this.byIp.delete(key);
		const userTs = drop(this.byUser.get(user));
		if (userTs?.length) this.byUser.set(user, userTs);
		else this.byUser.delete(user);
		this.all = this.all.filter((t) => t !== at);
	}

	/** The attempt was refused before the password was checked (server busy): uncount it. */
	cancel(ip: string, username: string, at: number) {
		this.takeBack(ip, normalizeUsername(username), at);
	}

	/** The password was right: clear the username's counter and uncount this attempt. */
	succeed(ip: string, username: string, at: number) {
		const user = normalizeUsername(username);
		this.takeBack(ip, user, at);
		this.byUser.delete(user);
	}
}

export const loginLimiter = new LoginLimiter();
/** Wrong current password on "change password": per user, same shape. */
export const passwordLimiter = new LoginLimiter({
	ip: { max: 10, ms: 15 * 60_000 },
	user: { max: 5, ms: 15 * 60_000 },
	global: { max: 100, ms: 60 * 60_000 },
	slowMs: 1500,
	name: "password_change",
});

/**
 * A fixed number of concurrent slots. Each scrypt run takes 32 MiB and most of a CPU core
 * for ~100 ms; requests that would run one beyond the slots get an immediate 429 instead of
 * queueing, so a burst of logins can't exhaust the container's memory or CPU.
 */
export class Slots {
	private used = 0;
	constructor(readonly size: number) {}
	/** A release function, or null when every slot is taken. */
	take(): (() => void) | null {
		if (this.used >= this.size) return null;
		this.used++;
		let released = false;
		return () => {
			if (!released) {
				released = true;
				this.used--;
			}
		};
	}
	get inUse() {
		return this.used;
	}
}

/** Shared by login and change password (2 × 32 MiB at most). */
export const scryptSlots = new Slots(2);

export const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------ known addresses

export const KNOWN_IP_TTL_MS = 90 * 86_400_000;
const knownIpHash = (userId: string, ip: string) =>
	sha256(`${userId}\n${addressKey(ip)}`);

/** Has this username signed in from this address within the last 90 days? */
export function isKnownLogin(
	username: string,
	ip: string,
	now = Date.now(),
): boolean {
	if (username.length > 64) return false;
	const user = db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.username, normalizeUsername(username)))
		.get();
	if (!user) return false;
	const row = db
		.select({ lastSeenAt: loginKnownIps.lastSeenAt })
		.from(loginKnownIps)
		.where(
			and(
				eq(loginKnownIps.userId, user.id),
				eq(loginKnownIps.ipHash, knownIpHash(user.id, ip)),
			),
		)
		.get();
	return Boolean(row && row.lastSeenAt > now - KNOWN_IP_TTL_MS);
}

/** Remember a successful sign-in from this address; forget addresses unused for 90 days. */
export function rememberLogin(userId: string, ip: string, now = Date.now()) {
	db.insert(loginKnownIps)
		.values({ userId, ipHash: knownIpHash(userId, ip), lastSeenAt: now })
		.onConflictDoUpdate({
			target: [loginKnownIps.userId, loginKnownIps.ipHash],
			set: { lastSeenAt: now },
		})
		.run();
	db.delete(loginKnownIps)
		.where(lt(loginKnownIps.lastSeenAt, now - KNOWN_IP_TTL_MS))
		.run();
}

// ------------------------------------------------------------- client address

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

/**
 * The client's address for rate limiting, or null when the server didn't report the TCP peer.
 * Callers must then refuse (fail closed) rather than put every client in one shared bucket.
 */
export function clientIp(
	request: Request,
	peer = peerAddress(request),
): string | null {
	if (isLoopback(peer)) {
		const cf = request.headers.get("cf-connecting-ip")?.trim();
		if (cf && cf.length <= 64 && /^[0-9a-fA-F:.]+$/.test(cf)) return cf;
	}
	return peer;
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
	// Hashed build files and the vendored exercise pictures carry no data (an old build's
	// files are served from the archive).
	return (
		PUBLIC_EXACT.has(pathname) ||
		pathname.startsWith("/assets/") ||
		pathname.startsWith("/exercise-images/")
	);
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
	"adapt",
	"coach",
	"exercises",
	"history",
	"onboarding",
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
