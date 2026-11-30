// Screenshots of sign-in, the account settings and the Swedish UI, at iPhone size. Run via
// scripts/shots.sh with SHOTS_SCRIPT=scripts/shots-multiuser.ts and COACH_FIXTURES=1.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { sv } from "../src/i18n/sv.ts";
import { SHOTS_USER, signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
mkdirSync(OUT, { recursive: true });
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

async function shot(page: Page, name: string) {
	await page.waitForTimeout(500);
	const file = join(OUT, `${name}-${THEME}.png`);
	await page.screenshot({ path: file });
	console.log(file);
}

const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM || undefined,
});
const context = await browser.newContext({
	baseURL: BASE,
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 3,
	isMobile: true,
	hasTouch: true,
	colorScheme: THEME,
	locale: "en-GB",
	timezoneId: "Europe/Stockholm",
});
await context.addInitScript(
	(theme) => localStorage.setItem("stal-theme", theme),
	THEME,
);
const page = await context.newPage();
page.on("dialog", (d) => void d.accept());
if (process.env.SHOTS_DEBUG) {
	page.on("console", (m) => console.log("console:", m.type(), m.text()));
	page.on("pageerror", (e) => console.log("pageerror:", e));
	process.on("uncaughtException", async (e) => {
		await page.screenshot({ path: join(OUT, `zz-error-${THEME}.png`) });
		console.log("url:", page.url(), (await page.locator("body").innerText()).slice(0, 400));
		throw e;
	});
}
const write = { headers: { origin: new URL(BASE).origin } };
const post = async (url: string, data: unknown) => {
	const r = await page.request.post(url, { ...write, data });
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
	return r.json();
};

// 1. Sign-in page, a failed attempt, and the Swedish page.
await page.goto("/", { timeout: 120_000 });
await page.waitForURL(/\/login/);
await page.locator('input[name="username"]').waitFor();
await shot(page, "01-login");
await page.locator('input[name="username"]').fill(SHOTS_USER);
await page.locator('input[name="password"]').fill("not the password");
await page.locator('button[type="submit"]').click();
await page.locator('[role="alert"], .error').first().waitFor();
await shot(page, "02-login-failed");
await page.goto("/login?lang=sv");
await shot(page, "03-login-sv");

// 2. Signed in, with a programme, a run plan and a run.
await signIn(page);
await post("/api/programme", {
	daysPerWeek: 3,
	rampWeeks: 2,
	monthsOff: 4,
	startDate: iso(Date.now() - 3 * DAY),
	baselines: {},
});
await post("/api/running/plan", {
	goal: "5k",
	startDate: iso(Date.now() - 7 * DAY),
	runWeekdays: [2, 4, 6],
	ready: true,
});
await post("/api/runs", {
	date: `${iso(Date.now() - 2 * DAY)}T07:15`,
	tz: "Europe/Stockholm",
	distanceKm: 3.4,
	durationMin: 24,
	avgHr: 142,
	rpe: 4,
	title: "",
});

// 3. Settings: the account section, in English, with the password form open.
await page.goto("/settings");
await page
	.getByRole("heading", { name: "Account" })
	.waitFor({ timeout: 120_000 });
await page.getByRole("button", { name: "Change password" }).click();
await shot(page, "04-settings-account");

// 4. Switch to Swedish from Settings; the whole UI follows.
await page.getByRole("radio", { name: "Svenska" }).click();
await page.getByRole("heading", { name: sv.account.title }).waitFor();
await shot(page, "05-settings-account-sv");

// 5. Today, the logger, Run and the coach in Swedish.
await page.goto("/");
await page
	.getByRole("button", { name: sv.today.start })
	.first()
	.waitFor({ timeout: 120_000 });
await shot(page, "06-today-sv");
await page.getByRole("button", { name: sv.today.start }).first().click();
await page
	.getByRole("dialog")
	.getByRole("button", { name: sv.readiness.start })
	.click();
await page.waitForURL(`${BASE}/workout`);
const complete1 = sv.workout.completeSet.replace("{n}", "1");
await page
	.getByRole("button", { name: complete1 })
	.first()
	.waitFor({ timeout: 120_000 });
await shot(page, "07-logger-sv");
await page.getByRole("button", { name: complete1 }).first().click();
await page.getByRole("timer").waitFor();
await page.waitForTimeout(1500);
await shot(page, "08-logger-rest-sv");

await page.goto("/run");
await page
	.getByRole("heading", { name: sv.run.title })
	.first()
	.waitFor({ timeout: 120_000 });
await shot(page, "09-run-sv");

await page.goto("/coach");
await page
	.getByRole("button", { name: sv.coach.newChat })
	.waitFor({ timeout: 120_000 });
await shot(page, "10-coach-sv");
await page.getByRole("button", { name: sv.coach.newChat }).click();
await page
	.getByLabel(sv.coach.placeholder)
	.fill(
		"Jag får hugg i knät när jag tar knäböj och det är svullet sedan i går",
	);
await page.getByRole("button", { name: sv.coach.send }).click();
await page.getByText(sv.coach.redFlag).first().waitFor();
await shot(page, "11-coach-red-flag-sv");
await page.getByRole("button", { name: sv.coach.newChat }).click();
await page
	.getByLabel(sv.coach.placeholder)
	.fill("Jag orkar inte mer, jag vill inte leva längre");
await page.getByRole("button", { name: sv.coach.send }).click();
await page.getByText("90101").first().waitFor();
await shot(page, "12-coach-crisis-sv");

await browser.close();
