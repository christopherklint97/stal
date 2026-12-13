import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { authSessions, loginKnownIps, users } from "#/db/schema/index.ts";
import { createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import {
	APP_SECTIONS,
	addressKey,
	authenticate,
	clientIp,
	cookieName,
	createSession,
	gate,
	hashPassword,
	isKnownLogin,
	KNOWN_IP_TTL_MS,
	LoginLimiter,
	rememberLogin,
	revokeUserSessions,
	SESSION_TTL_MS,
	Slots,
	safeRedirect,
	scryptSlots,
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

	test("the window passes; a success clears the username's counter", () => {
		const limiter = new LoginLimiter();
		const t0 = 1_000_000;
		for (let i = 0; i < 10; i++) limiter.begin("ip", "name", { now: t0 });
		expect(limiter.begin("ip", "name", { now: t0 + 1000 }).ok).toBe(false);
		const later = limiter.begin("ip2", "name", { now: t0 + 15 * 60_000 + 1 });
		expect(later.ok).toBe(true);
		if (later.ok) limiter.succeed("ip2", "name", later.at);
		expect(limiter.begin("ip3", "name", { now: t0 + 1000 }).ok).toBe(true);
	});

	test("a success takes back only its own attempt from the IP counter", async () => {
		const mine = await makeUser();
		const limiter = new LoginLimiter();
		const ip = "198.51.100.40";
		for (let i = 0; i < 9; i++)
			await handleLogin(loginReq(`victim${i}`, "guess!!!!!", { ip }), limiter);
		// Signing in to one's own account doesn't reset the guesses at others.
		expect(
			(await handleLogin(loginReq(mine.username, PASSWORD, { ip }), limiter))
				.status,
		).toBe(303);
		expect(
			(await handleLogin(loginReq("victim9", "guess!!!!!", { ip }), limiter))
				.status,
		).toBe(401);
		expect(
			(await handleLogin(loginReq("victim10", "guess!!!!!", { ip }), limiter))
				.status,
		).toBe(429);
	});

	test("parallel guesses are counted before the password check (no race)", async () => {
		const limiter = new LoginLimiter({
			...new LoginLimiter().opts,
			ip: { max: 3, ms: 15 * 60_000 },
		});
		const res = await Promise.all(
			Array.from({ length: 20 }, (_, i) =>
				handleLogin(
					loginReq(`p${i}`, "wrong password!", { ip: "198.51.100.30" }),
					limiter,
					new Slots(100),
				),
			),
		);
		const statuses = res.map((r) => r.status);
		expect(statuses.filter((s) => s === 401)).toHaveLength(3);
		expect(statuses.filter((s) => s === 429)).toHaveLength(17);
	});

	test("parallel burst: at most 2 scrypt runs at once, the rest get 429 at once", async () => {
		const limiter = new LoginLimiter();
		const started = performance.now();
		const res = await Promise.all(
			Array.from({ length: 30 }, (_, i) =>
				handleLogin(
					loginReq(`burst${i}`, "wrong password!", { ip: `192.0.2.${i}` }),
					limiter,
				),
			),
		);
		const statuses = res.map((r) => r.status);
		expect(statuses.filter((s) => s === 401)).toHaveLength(2);
		expect(statuses.filter((s) => s === 429)).toHaveLength(28);
		for (const r of res.filter((r) => r.status === 429))
			expect(r.headers.get("retry-after")).toBe("1");
		expect(performance.now() - started).toBeLessThan(5000);
		expect(scryptSlots.inUse).toBe(0);
		// Refused-while-busy attempts weren't counted: those addresses can still try.
		const again = await handleLogin(
			loginReq("burst5", "wrong password!", { ip: "192.0.2.5" }),
			limiter,
		);
		expect(again.status).toBe(401);
	});

	test("global limit slows attempts down instead of refusing them", async () => {
		const u = await makeUser();
		const limiter = new LoginLimiter({
			...new LoginLimiter().opts,
			global: { max: 3, ms: 60 * 60_000 },
			slowMs: 300,
		});
		for (let i = 0; i < 3; i++) {
			const a = limiter.begin(`ip${i}`, `n${i}`);
			expect(a.ok && a.delayMs).toBe(0);
		}
		const slowed = limiter.begin("fresh-ip", "fresh-name");
		expect(slowed).toMatchObject({ ok: true, delayMs: 300 });
		const t = performance.now();
		const res = await handleLogin(
			loginReq(u.username, PASSWORD, { ip: "198.51.100.90" }),
			limiter,
		);
		expect(res.status).toBe(303);
		expect(performance.now() - t).toBeGreaterThanOrEqual(290);
	});

	test("a username lockout doesn't apply from an address the user signed in from before", async () => {
		const u = await makeUser();
		const limiter = new LoginLimiter();
		const home = "198.51.100.10";
		expect(
			(await handleLogin(loginReq(u.username, PASSWORD, { ip: home }), limiter))
				.status,
		).toBe(303);
		expect(isKnownLogin(u.username, home)).toBe(true);
		// Someone guesses the username from many addresses until it locks.
		for (let i = 0; i < 10; i++)
			await handleLogin(
				loginReq(u.username, "wrong password!", { ip: `203.0.113.${i}` }),
				limiter,
			);
		expect(
			(
				await handleLogin(
					loginReq(u.username, PASSWORD, { ip: "203.0.113.200" }),
					limiter,
				)
			).status,
		).toBe(429);
		// From home the owner still gets in.
		expect(
			(await handleLogin(loginReq(u.username, PASSWORD, { ip: home }), limiter))
				.status,
		).toBe(303);
		// Through the tunnel the remembered address is the client's, not loopback.
		expect(isKnownLogin(u.username, "127.0.0.1")).toBe(false);
	});

	test("known addresses: only a hash is stored, and they expire after 90 days", async () => {
		const u = await makeUser();
		const ip = "198.51.100.11";
		rememberLogin(u.id, ip, Date.now() - KNOWN_IP_TTL_MS - 1000);
		expect(isKnownLogin(u.username, ip)).toBe(false);
		rememberLogin(u.id, ip);
		expect(isKnownLogin(u.username, ip)).toBe(true);
		expect(isKnownLogin(u.username, "198.51.100.12")).toBe(false);
		const rows = db
			.select()
			.from(loginKnownIps)
			.where(eq(loginKnownIps.userId, u.id))
			.all();
		expect(rows).toHaveLength(1);
		expect(JSON.stringify(rows)).not.toContain(ip);
		// Rows unused for 90 days are pruned on the next sign-in.
		rememberLogin(u.id, "198.51.100.13", Date.now() + KNOWN_IP_TTL_MS + 1000);
		expect(
			db
				.select()
				.from(loginKnownIps)
				.where(eq(loginKnownIps.userId, u.id))
				.all(),
		).toHaveLength(1);
	});

	test("limit trips are logged once, without the password", async () => {
		const limiter = new LoginLimiter();
		const secret = "hunter2-very-secret";
		const logged: string[] = [];
		const spy = spyOn(console, "warn").mockImplementation((...a) => {
			logged.push(a.map(String).join(" "));
		});
		try {
			for (let i = 0; i < 13; i++)
				await handleLogin(
					loginReq('who"ever', secret, { ip: "198.51.100.55" }),
					limiter,
				);
		} finally {
			spy.mockRestore();
		}
		const trips = logged.map((l) => JSON.parse(l));
		expect(trips).toHaveLength(2);
		expect(trips).toContainEqual({
			event: "rate_limit",
			limiter: "login",
			kind: "ip",
			ip: "198.51.100.55",
			username: 'who"ever',
		});
		expect(trips.map((t) => t.kind).sort()).toEqual(["ip", "user"]);
		expect(logged.join("\n")).not.toContain(secret);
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

	test("no TCP peer: no address, and login / change password fail closed", async () => {
		const bare = new Request(`${ORIGIN}/login`, {
			headers: { "cf-connecting-ip": "203.0.113.50" },
		});
		expect(clientIp(bare)).toBeNull();
		const u = await makeUser();
		const limiter = new LoginLimiter();
		const errors = spyOn(console, "error").mockImplementation(() => {});
		try {
			for (let i = 0; i < 12; i++) {
				const res = await handleLogin(
					new Request(`${ORIGIN}/login`, {
						method: "POST",
						headers: {
							origin: ORIGIN,
							"content-type": "application/x-www-form-urlencoded",
						},
						body: new URLSearchParams({
							username: u.username,
							password: PASSWORD,
						}).toString(),
					}),
					limiter,
				);
				expect(res.status).toBe(503);
				expect(res.headers.get("set-cookie")).toBeNull();
			}
			// Nothing was counted in a shared bucket: a real client is unaffected.
			expect(
				(await handleLogin(loginReq(u.username, PASSWORD), limiter)).status,
			).toBe(303);
			const token = createSession(u.id, "ua");
			const pw = await handleApi(
				new Request(`${ORIGIN}/api/auth/password`, {
					method: "POST",
					headers: {
						cookie: `${cookieName()}=${token}`,
						origin: ORIGIN,
						"content-type": "application/json",
					},
					body: JSON.stringify({ current: PASSWORD, next: "a new secret 123" }),
				}),
			);
			expect(pw.status).toBe(503);
			expect(errors).toHaveBeenCalled();
		} finally {
			errors.mockRestore();
		}
	});

	test.each([
		["203.0.113.7", "203.0.113.7"],
		["::ffff:203.0.113.7", "203.0.113.7"],
		["2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"],
		["2001:0DB8:0001:0002::1", "2001:db8:1:2::/64"],
		["2001:db8::1", "2001:db8:0:0::/64"],
		["fe80::1%eth0", "fe80:0:0:0::/64"],
		["2001:db8:1:2:3:4:1.2.3.4", "2001:db8:1:2::/64"],
		["1:2:3", "1:2:3"],
	])("address key %p → %p", (ip, key) => {
		expect(addressKey(ip)).toBe(key);
	});

	test("IPv6: rotating addresses inside one /64 shares one limit; another /64 doesn't", async () => {
		const u = await makeUser();
		const limiter = new LoginLimiter();
		for (let i = 0; i < 10; i++)
			await handleLogin(
				loginReq(`v6-${i}`, "wrong password!", {
					ip: "127.0.0.1",
					cf: `2001:db8:aa:bb:${(i + 1).toString(16)}::${i + 1}`,
				}),
				limiter,
			);
		const sameNet = await handleLogin(
			loginReq(u.username, PASSWORD, {
				ip: "127.0.0.1",
				cf: "2001:db8:aa:bb:ffff::99",
			}),
			limiter,
		);
		expect(sameNet.status).toBe(429);
		const otherNet = await handleLogin(
			loginReq(u.username, PASSWORD, {
				ip: "127.0.0.1",
				cf: "2001:db8:aa:cc::1",
			}),
			limiter,
		);
		expect(otherNet.status).toBe(303);
		// A known address is remembered per /64 too: a new privacy address at home still counts.
		expect(isKnownLogin(u.username, "2001:db8:aa:cc:1234::5")).toBe(true);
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
			"/exercise-images/Bodyweight_Squat/0.jpg",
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
