import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { authSessions, users } from "#/db/schema/index.ts";
import { createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import {
	APP_SECTIONS,
	authenticate,
	clientIp,
	cookieName,
	createSession,
	gate,
	hashPassword,
	LoginLimiter,
	revokeUserSessions,
	SESSION_TTL_MS,
	safeRedirect,
	setPassword,
	verifyPassword,
} from "./auth.ts";
import { handleLogin } from "./login.ts";

const PASSWORD = "correct horse battery";

async function makeUser(password: string | null = PASSWORD) {
	const now = Date.now();
	const row = {
		id: randomUUID(),
		username: `u${randomUUID().slice(0, 8)}`,
		displayName: "",
		passwordHash: password ? await hashPassword(password) : null,
		role: "member" as const,
		locale: null,
		createdAt: now,
		updatedAt: now,
	};
	db.insert(users).values(row).run();
	return row;
}

/** A request as it reaches the server: `ip` is the TCP peer (srvx sets it). */
function req(
	path: string,
	init: RequestInit & { ip?: string; headers?: Record<string, string> } = {},
) {
	const { ip = "127.0.0.1", ...rest } = init;
	return Object.assign(new Request(`${ORIGIN}${path}`, rest), { ip });
}

function loginReq(
	username: string,
	password: string,
	opts: { ip?: string; cf?: string; next?: string } = {},
) {
	return req(
		`/login${opts.next ? `?next=${encodeURIComponent(opts.next)}` : ""}`,
		{
			method: "POST",
			ip: opts.ip ?? "203.0.113.9",
			headers: {
				origin: ORIGIN,
				"content-type": "application/x-www-form-urlencoded",
				...(opts.cf ? { "cf-connecting-ip": opts.cf } : {}),
			},
			body: new URLSearchParams({ username, password }).toString(),
		},
	);
}

const tokenOf = (res: Response) =>
	/=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "";
const withCookie = (token: string, path = "/api/me") =>
	req(path, { headers: { cookie: `${cookieName()}=${token}` } });

describe("passwords", () => {
	test("scrypt round trip; wrong or missing hash fails", async () => {
		const hash = await hashPassword(PASSWORD);
		expect(hash).not.toContain(PASSWORD);
		expect(await verifyPassword(PASSWORD, hash)).toBe(true);
		expect(await verifyPassword("wrong password!", hash)).toBe(false);
		expect(await verifyPassword(PASSWORD, null)).toBe(false);
		expect(await verifyPassword(PASSWORD, "garbage")).toBe(false);
	});
});

describe("login", () => {
	test("success: 303 to the safe next path with a HttpOnly, Secure, Lax session cookie", async () => {
		const u = await makeUser();
		const res = await handleLogin(
			loginReq(u.username, PASSWORD, { next: "/history?x=1" }),
			new LoginLimiter(),
		);
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe("/history?x=1");
		const cookie = res.headers.get("set-cookie") ?? "";
		expect(cookie).toStartWith("__Host-stal_session=");
		for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"])
			expect(cookie).toContain(attr);
		expect(cookie).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`);
		expect(authenticate(withCookie(tokenOf(res)))?.user.id).toBe(u.id);
	});

	test("wrong password, unknown user and password-less user give the same answer", async () => {
		const u = await makeUser();
		const noPw = await makeUser(null);
		const limiter = new LoginLimiter();
		const bodies = [];
		for (const [name, pw] of [
			[u.username, "wrong password!"],
			["nobody-here", PASSWORD],
			[noPw.username, "anything at all"],
		] as const) {
			const res = await handleLogin(loginReq(name, pw), limiter);
			expect(res.status).toBe(401);
			expect(res.headers.get("set-cookie")).toBeNull();
			bodies.push((await res.text()).replace(/value="[^"]*"/g, ""));
		}
		expect(new Set(bodies).size).toBe(1);
	});

	test("an open redirect in next is ignored", async () => {
		const u = await makeUser();
		const res = await handleLogin(
			loginReq(u.username, PASSWORD, { next: "//evil.example/x" }),
			new LoginLimiter(),
		);
		expect(res.headers.get("location")).toBe("/");
	});
});

describe("login rate limits", () => {
	test("per IP: blocks after 10 failures, even with the right password", async () => {
		const u = await makeUser();
		const limiter = new LoginLimiter();
		for (let i = 0; i < 10; i++)
			expect(
				(
					await handleLogin(
						loginReq(`x${i}`, "wrong password!", { ip: "198.51.100.1" }),
						limiter,
					)
				).status,
			).toBe(401);
		const blocked = await handleLogin(
			loginReq(u.username, PASSWORD, { ip: "198.51.100.1" }),
			limiter,
		);
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
		expect(blocked.headers.get("set-cookie")).toBeNull();
		// Another address is unaffected.
		expect(
			(
				await handleLogin(
					loginReq(u.username, PASSWORD, { ip: "198.51.100.2" }),
					limiter,
				)
			).status,
		).toBe(303);
	});

	test("per username: spreading guesses over many IPs does not help", async () => {
		const u = await makeUser();
		const limiter = new LoginLimiter();
		for (let i = 0; i < 10; i++)
			await handleLogin(
				loginReq(u.username.toUpperCase(), "wrong password!", {
					ip: `192.0.2.${i}`,
				}),
				limiter,
			);
		const res = await handleLogin(
			loginReq(u.username, PASSWORD, { ip: "192.0.2.200" }),
			limiter,
		);
		expect(res.status).toBe(429);
	});

	test("the window passes; a success clears the counters", () => {
		const limiter = new LoginLimiter();
		const t0 = 1_000_000;
		for (let i = 0; i < 10; i++) limiter.fail("ip", "name", t0);
		expect(limiter.check("ip", "name", t0 + 1000).ok).toBe(false);
		expect(limiter.check("ip", "name", t0 + 15 * 60_000 + 1).ok).toBe(true);
		limiter.succeed("ip", "name");
		expect(limiter.check("ip", "name", t0 + 1000).ok).toBe(true);
	});

	test("global cap across all IPs and names", () => {
		const limiter = new LoginLimiter();
		for (let i = 0; i < 100; i++) limiter.fail(`ip${i}`, `n${i}`, 5000);
		expect(limiter.check("fresh-ip", "fresh-name", 5001).ok).toBe(false);
	});
});

describe("client address", () => {
	test("CF-Connecting-IP is trusted only from loopback (the tunnel)", () => {
		const viaTunnel = req("/", {
			ip: "127.0.0.1",
			headers: { "cf-connecting-ip": "203.0.113.50" },
		});
		expect(clientIp(viaTunnel)).toBe("203.0.113.50");
		const direct = req("/", {
			ip: "198.51.100.7",
			headers: { "cf-connecting-ip": "203.0.113.50" },
		});
		expect(clientIp(direct)).toBe("198.51.100.7");
		const junk = req("/", {
			ip: "::1",
			headers: { "cf-connecting-ip": "1.2.3.4, <script>" },
		});
		expect(clientIp(junk)).toBe("::1");
	});

	test("rotating a spoofed header from a non-loopback peer cannot dodge the IP limit", async () => {
		const limiter = new LoginLimiter();
		for (let i = 0; i < 10; i++)
			await handleLogin(
				loginReq(`n${i}`, "wrong password!", {
					ip: "198.51.100.66",
					cf: `10.0.0.${i}`,
				}),
				limiter,
			);
		const res = await handleLogin(
			loginReq("someone", "wrong password!", {
				ip: "198.51.100.66",
				cf: "10.0.0.99",
			}),
			limiter,
		);
		expect(res.status).toBe(429);
	});
});

describe("sessions", () => {
	test("only the hash of the token is stored", async () => {
		const u = await makeUser();
		const token = createSession(u.id, "ua");
		const rows = db
			.select()
			.from(authSessions)
			.where(eq(authSessions.userId, u.id))
			.all();
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).not.toBe(token);
	});

	test("logout revokes the session and clears the cookie and site data", async () => {
		const u = await makeUser();
		const token = createSession(u.id, "ua");
		const res = await handleApi(
			req("/api/auth/logout", {
				method: "POST",
				headers: { cookie: `${cookieName()}=${token}`, origin: ORIGIN },
			}),
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
		expect(res.headers.get("clear-site-data")).toContain('"storage"');
		expect(authenticate(withCookie(token))).toBeNull();
		expect((await handleApi(withCookie(token))).status).toBe(401);
	});

	test("changing the password signs out other devices and keeps this one", async () => {
		const u = await makeUser();
		const here = createSession(u.id, "phone");
		const other = createSession(u.id, "laptop");
		const res = await handleApi(
			req("/api/auth/password", {
				method: "POST",
				headers: {
					cookie: `${cookieName()}=${here}`,
					origin: ORIGIN,
					"content-type": "application/json",
				},
				body: JSON.stringify({ current: PASSWORD, next: "a brand new secret" }),
			}),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, signedOut: 1 });
		expect(authenticate(withCookie(here))?.user.id).toBe(u.id);
		expect(authenticate(withCookie(other))).toBeNull();
		const login = await handleLogin(
			loginReq(u.username, "a brand new secret"),
			new LoginLimiter(),
		);
		expect(login.status).toBe(303);
	});

	test("change password: wrong current password is refused, then rate limited", async () => {
		const u = await makeUser();
		const token = createSession(u.id, "ua");
		const attempt = () =>
			handleApi(
				req("/api/auth/password", {
					method: "POST",
					ip: "203.0.113.77",
					headers: {
						cookie: `${cookieName()}=${token}`,
						origin: ORIGIN,
						"content-type": "application/json",
					},
					body: JSON.stringify({
						current: "not my password",
						next: "whatever123456",
					}),
				}),
			);
		const statuses = [];
		for (let i = 0; i < 6; i++) statuses.push((await attempt()).status);
		expect(statuses.slice(0, 5)).toEqual([403, 403, 403, 403, 403]);
		expect(statuses[5]).toBe(429);
	});

	test("reset from the user script (setPassword) revokes every session", async () => {
		const u = await makeUser();
		const a = createSession(u.id, "a");
		createSession(u.id, "b");
		expect(await setPassword(u.id, "reset by admin 123")).toBe(2);
		expect(authenticate(withCookie(a))).toBeNull();
		expect(revokeUserSessions(u.id)).toBe(0);
	});

	test("sliding expiry: renewed at most once a day; expired sessions are refused", async () => {
		const u = await makeUser();
		const t0 = Date.now();
		const token = createSession(u.id, "ua", t0);
		expect(authenticate(withCookie(token), t0 + 1000)?.refresh).toBeNull();
		const later = t0 + 2 * 86_400_000;
		const slid = authenticate(withCookie(token), later);
		expect(slid?.refresh).toContain(token);
		// The session now ends a full TTL after the last renewal, not after creation.
		const row = db
			.select()
			.from(authSessions)
			.where(eq(authSessions.userId, u.id))
			.get();
		expect(row?.expiresAt).toBe(later + SESSION_TTL_MS);
		expect(
			authenticate(withCookie(token), later + SESSION_TTL_MS + 1),
		).toBeNull();
	});

	test("a user whose password was removed cannot use an old session", async () => {
		const u = await makeUser();
		const token = createSession(u.id, "ua");
		db.update(users)
			.set({ passwordHash: null })
			.where(eq(users.id, u.id))
			.run();
		expect(authenticate(withCookie(token))).toBeNull();
	});
});

describe("gate", () => {
	test("public: login, health, static files; everything else needs a session", () => {
		for (const p of [
			"/login",
			"/api/health",
			"/sw.js",
			"/manifest.webmanifest",
			"/assets/x.js",
		])
			expect(gate(req(p)).kind).toBe("public");
		const page = gate(
			req("/history", { headers: { "sec-fetch-dest": "document" } }),
		);
		expect(page.kind).toBe("deny");
		if (page.kind === "deny") {
			expect(page.response.status).toBe(303);
			expect(page.response.headers.get("location")).toBe(
				"/login?next=%2Fhistory",
			);
		}
		const api = gate(req("/api/bootstrap"));
		expect(api.kind === "deny" && api.response.status).toBe(401);
	});

	test("writes need our Origin, even with a valid session", () => {
		const u = createTestUser();
		const h = headersFor(u);
		const ok = gate(req("/api/sync", { method: "POST", headers: h }));
		expect(ok.kind).toBe("user");
		const foreign = gate(
			req("/api/sync", {
				method: "POST",
				headers: { ...h, origin: "https://evil.example" },
			}),
		);
		expect(foreign.kind === "deny" && foreign.response.status).toBe(403);
		const crossSite = gate(
			req("/api/sync", {
				method: "POST",
				headers: { ...h, "sec-fetch-site": "cross-site" },
			}),
		);
		expect(crossSite.kind === "deny" && crossSite.response.status).toBe(403);
		const loginCsrf = gate(
			req("/login", {
				method: "POST",
				headers: { origin: "https://evil.example" },
			}),
		);
		expect(loginCsrf.kind).toBe("deny");
	});

	test("a forged or oversized cookie is just unauthenticated", () => {
		expect(authenticate(withCookie("nope"))).toBeNull();
		expect(authenticate(withCookie("x".repeat(500)))).toBeNull();
	});
});

describe("safeRedirect", () => {
	test.each([
		["/", "/"],
		["/run", "/run"],
		["/run?tab=plan#x", "/run?tab=plan#x"],
		["/history/abc-123", "/history/abc-123"],
		["/coach/drafts/d1?x=1", "/coach/drafts/d1?x=1"],
		// other hosts, absolute and protocol-relative
		["//evil.example", "/"],
		["https://evil.example/", "/"],
		["http:evil.example", "/"],
		["javascript:alert(1)", "/"],
		// dot segments that normalise to "//host"
		["/.//evil.example", "/"],
		["/..//evil.example", "/"],
		["/./..//evil.example/run", "/"],
		["/run/..//evil.example", "/"],
		["/run/../..//evil.example", "/"],
		// backslashes and encoded slashes / backslashes
		["/\\evil.example", "/"],
		["/run\\..\\x", "/"],
		["/%2F%2Fevil.example", "/"],
		["/%2f/evil.example", "/"],
		["/%5Cevil.example", "/"],
		["/%5c%5cevil.example", "/"],
		["/run/%2F%2Fevil.example", "/"],
		// not a page of the app
		["/login", "/"],
		["/login?next=/run", "/"],
		["/api/health", "/"],
		["/log", "/"],
		["/evil.example", "/"],
		["/a\nb", "/"],
		["/run\tx", "/"],
		["", "/"],
		[null, "/"],
		[undefined, "/"],
	])("%p → %p", (input, out) => {
		expect(safeRedirect(input)).toBe(out);
	});

	test("every page section of src/routes is allowed, nothing else", () => {
		const sections = new Set(
			readdirSync(new URL("../routes", import.meta.url))
				.filter((f) => f.endsWith(".tsx") && !f.startsWith("__"))
				.map((f) => f.split(".")[0] as string)
				.filter((s) => s !== "index"),
		);
		expect([...APP_SECTIONS].sort()).toEqual([...sections].sort());
	});

	test("the login redirect keeps a safe next and drops the rest", async () => {
		const u = await makeUser();
		for (const [next, location] of [
			["/run?tab=plan", "/run?tab=plan"],
			["/.//evil.example", "/"],
			["/..//evil.example", "/"],
			["/%5Cevil.example", "/"],
			["https://evil.example/", "/"],
		] as const) {
			const res = await handleLogin(
				loginReq(u.username, PASSWORD, { next, ip: "198.51.100.77" }),
				new LoginLimiter(),
			);
			expect(res.status).toBe(303);
			expect(res.headers.get("location")).toBe(location);
		}
	});
});
