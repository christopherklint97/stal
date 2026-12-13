// Checks the production build (.output) the way it runs in the container: loopback HOST/PORT,
// a migrated database and a claimed owner account. Run after `bun run build`:
//   bun scripts/smoke-build.ts
// - The server reports the TCP peer (`request.ip`): signing in without CF-Connecting-IP works
//   (without a peer address it would be refused with 503).
// - CF-Connecting-IP from loopback is the rate-limit key: one address gets locked, another
//   isn't; a parallel burst runs at most two password checks.
// - Pages carry a per-response CSP nonce and every inline script has it.
// - /assets files of an earlier build are served from the asset archive (the request reaches
//   src/server.ts instead of Nitro's static 404); unknown ones are a plain 404.
// SMOKE_BROWSER=1 also loads the app in Chromium (Playwright; CHROMIUM=/path for a system
// browser) and fails on any CSP violation, then checks that an injected inline script is blocked.
// SMOKE_PORT picks the port (default 3297).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const port = Number(process.env.SMOKE_PORT ?? 3297);
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), "stal-smoke-"));
const username = "smoke";
const password = randomBytes(18).toString("base64url");
const env = {
	...process.env,
	NODE_ENV: "production",
	HOST: "127.0.0.1",
	PORT: String(port),
	PUBLIC_URL: base,
	DATA_DIR: dir,
	DATABASE_URL: join(dir, "stal.db"),
	DISABLE_JOBS: "1",
	OPENROUTER_API_KEY: "",
	GARMIN_API_KEY: "",
};

let failures = 0;
function check(ok: boolean, what: string, detail?: unknown) {
	if (ok) console.log(`ok   ${what}`);
	else {
		failures++;
		console.log(
			`FAIL ${what}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`,
		);
	}
}

function run(args: string[], input?: string) {
	const r = spawnSync("bun", args, { cwd: root, env, input, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`bun ${args.join(" ")}: ${r.stderr}`);
}

const login = (user: string, pw: string, cf?: string): Promise<Response> =>
	fetch(`${base}/login`, {
		method: "POST",
		redirect: "manual",
		headers: {
			origin: base,
			"content-type": "application/x-www-form-urlencoded",
			...(cf ? { "cf-connecting-ip": cf } : {}),
		},
		body: new URLSearchParams({ username: user, password: pw }).toString(),
	});

const cookieOf = (res: Response) =>
	(res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

async function page(path: string, cookie: string) {
	const res = await fetch(`${base}${path}`, {
		headers: { cookie, "sec-fetch-dest": "document" },
	});
	const html = await res.text();
	const csp = res.headers.get("content-security-policy") ?? "";
	const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? "";
	const inline = [...html.matchAll(/<script\b([^>]*)>/gi)]
		.map((m) => m[1] ?? "")
		.filter((attrs) => !/\bsrc=/.test(attrs));
	return { res, csp, nonce, inline };
}

async function browserCheck(cookieless: string) {
	const { chromium } = await import("@playwright/test");
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM || undefined,
	});
	try {
		const context = await browser.newContext();
		await context.addInitScript(() => {
			const w = window as unknown as { __csp: string[] };
			w.__csp = [];
			document.addEventListener("securitypolicyviolation", (e) =>
				w.__csp.push(
					`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`,
				),
			);
		});
		const p = await context.newPage();
		const consoleCsp: string[] = [];
		const errors: string[] = [];
		p.on("console", (m) => {
			if (/content security policy/i.test(m.text())) consoleCsp.push(m.text());
			if (m.type() === "error") errors.push(m.text());
		});
		p.on("pageerror", (e) => errors.push(e.message));
		await p.goto(`${base}/login`);
		await p.fill('input[name="username"]', username);
		await p.fill('input[name="password"]', cookieless);
		await Promise.all([
			p.waitForURL(`${base}/`),
			p.click('button[type="submit"]'),
		]);
		const violations: string[] = [];
		for (const path of ["/", "/run", "/history", "/settings", "/coach"]) {
			await p.goto(`${base}${path}`, { waitUntil: "networkidle" });
			await p.waitForTimeout(500);
			violations.push(
				...(await p.evaluate(
					() => (window as unknown as { __csp: string[] }).__csp,
				)),
			);
		}
		check(
			violations.length === 0 && consoleCsp.length === 0,
			"Chromium: no CSP violations on /, /run, /history, /settings, /coach",
			[...violations, ...consoleCsp],
		);
		check(errors.length === 0, "Chromium: no page errors", errors);
		const injected = await p.evaluate(async () => {
			const s = document.createElement("script");
			s.textContent = "window.__injected = true";
			document.body.append(s);
			await new Promise((r) => setTimeout(r, 100));
			const w = window as unknown as { __injected?: boolean; __csp: string[] };
			return { ran: w.__injected === true, violations: w.__csp.length };
		});
		check(
			!injected.ran && injected.violations > 0,
			"Chromium: an injected inline script is blocked",
			injected,
		);
	} finally {
		await browser.close();
	}
}

const server = spawn("bun", [".output/server/index.mjs"], {
	cwd: root,
	env,
	stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (d) => {
	log += d;
});
server.stderr.on("data", (d) => {
	log += d;
});

try {
	run(["scripts/migrate.ts"]);
	run(["scripts/user.ts", "rename", "owner", username]);
	run(["scripts/user.ts", "passwd", username], `${password}\n`);

	let up = false;
	for (let i = 0; i < 60 && !up; i++) {
		up = await fetch(`${base}/api/health`)
			.then((r) => r.ok)
			.catch(() => false);
		if (!up) await Bun.sleep(500);
	}
	if (!up) throw new Error(`server did not start:\n${log}`);

	// An earlier build's hashed file, as the archive keeps it on the data volume.
	mkdirSync(join(dir, "asset-archive"), { recursive: true });
	writeFileSync(join(dir, "asset-archive", "old-build-smoke.js"), "void 0;\n");
	const archived = await fetch(`${base}/assets/old-build-smoke.js`);
	check(
		archived.status === 200 &&
			(archived.headers.get("cache-control") ?? "").includes("immutable"),
		"an earlier build's /assets file is served from the archive",
		{ status: archived.status, cc: archived.headers.get("cache-control") },
	);
	const missing = await fetch(`${base}/assets/no-such-build-file.js`);
	check(
		missing.status === 404 &&
			(missing.headers.get("content-type") ?? "").startsWith("text/plain"),
		"an unknown /assets file is a plain 404",
		{ status: missing.status, type: missing.headers.get("content-type") },
	);

	// The peer address is known: no CF header, still signs in (not 503).
	const direct = await login(username, password);
	check(
		direct.status === 303,
		"sign-in without CF-Connecting-IP uses the TCP peer",
		direct.status,
	);
	const cookie = cookieOf(direct);

	// Per-address limit keyed on CF-Connecting-IP from loopback.
	const statuses: number[] = [];
	for (let i = 0; i < 10; i++)
		statuses.push(
			(await login(`nobody${i}`, "wrong password", "203.0.113.7")).status,
		);
	check(
		statuses.every((s) => s === 401),
		"10 wrong passwords from one address: 401",
		statuses,
	);
	const locked = await login(username, password, "203.0.113.7");
	check(
		locked.status === 429,
		"that address is then refused, even with the right password",
		locked.status,
	);
	const other = await login(username, password, "203.0.113.8");
	check(other.status === 303, "another address still signs in", other.status);

	// A parallel burst: at most two password checks run, the rest get 429 at once.
	const burst = await Promise.all(
		Array.from({ length: 12 }, (_, i) =>
			login(`burst${i}`, "wrong password", `198.51.100.${i + 1}`).then(
				(r) => r.status,
			),
		),
	);
	check(
		burst.filter((s) => s === 401).length <= 2 &&
			burst.filter((s) => s === 429).length >= 10,
		"parallel burst: at most 2 password checks, the rest 429",
		burst,
	);

	// CSP: a nonce per response, on every inline script, nothing else inline allowed.
	const a = await page("/", cookie);
	const b = await page("/run", cookie);
	check(a.res.status === 200, "signed-in page loads", a.res.status);
	for (const [name, p] of [
		["/", a],
		["/run", b],
	] as const) {
		const scriptSrc = p.csp.split("; ").find((d) => d.startsWith("script-src"));
		check(
			scriptSrc === `script-src 'self' 'nonce-${p.nonce}'` &&
				p.nonce.length >= 16,
			`${name}: script-src is 'self' plus a nonce`,
			scriptSrc,
		);
		check(
			p.inline.length > 0 &&
				p.inline.every((attrs) => attrs.includes(`nonce="${p.nonce}"`)),
			`${name}: all ${p.inline.length} inline scripts carry the nonce`,
			p.inline.filter((attrs) => !attrs.includes(`nonce="${p.nonce}"`)),
		);
	}
	check(a.nonce !== b.nonce, "each response has its own nonce");
	const loginPage = await fetch(`${base}/login`);
	check(
		/script-src 'self'(;|$)/.test(
			loginPage.headers.get("content-security-policy") ?? "",
		),
		"the login page allows no inline script",
		loginPage.headers.get("content-security-policy"),
	);

	if (process.env.SMOKE_BROWSER === "1") await browserCheck(password);
} catch (e) {
	failures++;
	console.log(`FAIL ${(e as Error).message}`);
} finally {
	server.kill();
	rmSync(dir, { recursive: true, force: true });
}

if (failures) {
	console.log(
		`\n${failures} check(s) failed. Server log:\n${log.slice(-4000)}`,
	);
	process.exit(1);
}
console.log("\nbuild smoke test passed");
