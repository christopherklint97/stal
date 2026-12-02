// Screenshots of the gym feedback fixes at iPhone size, in English and Swedish: Today on a rest
// day with the week strip (done, missed, lifting, running and rest days), moving a session, the
// logger's Start rest control (idle and while resting) and Today right after a workout. Run via
// scripts/shots.sh with SHOTS_SCRIPT=scripts/shots-owner-feedback.ts; SHOTS_DB (set by
// shots.sh) is the throwaway database, used only to add the sessions done earlier this week.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { defaultLiftWeekdays } from "../src/engine/lift-week.ts";
import { dayOf, isoOf, weekday, weekOf } from "../src/engine/run/days.ts";
import { en } from "../src/i18n/en.ts";
import type { Messages } from "../src/i18n/index.ts";
import { sv } from "../src/i18n/sv.ts";
import type { Bootstrap } from "../src/lib/api-types.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
const DB = process.env.SHOTS_DB;
if (!DB) throw new Error("SHOTS_DB is not set (run via scripts/shots.sh)");
mkdirSync(OUT, { recursive: true });
const TZ = "Europe/Stockholm";

let lang = "en";
let m: Messages = en;
async function shot(page: Page, name: string) {
	await page.waitForTimeout(700);
	const file = join(OUT, `${name}-${lang}-${THEME}.png`);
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
	timezoneId: TZ,
});
await context.addInitScript(
	(theme) => localStorage.setItem("stal-theme", theme),
	THEME,
);
const page = await context.newPage();
page.on("dialog", (d) => void d.accept());
const write = { headers: { origin: new URL(BASE).origin } };
async function send(method: "PUT" | "POST", url: string, data: unknown) {
	const r = await page.request.fetch(url, { ...write, method, data });
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
	return r.json();
}
const todayIso = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(
	Date.now(),
);
const today = dayOf(todayIso);
const monday = weekOf(today);

async function both(fn: () => Promise<void>) {
	for (const [locale, msgs] of [
		["en", en],
		["sv", sv],
	] as const) {
		lang = locale;
		m = msgs;
		await send("PUT", "/api/me", { locale });
		await fn();
	}
}

async function toTop(selector: string) {
	await page.locator(selector).first().scrollIntoViewIfNeeded();
	await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (el) window.scrollBy(0, el.getBoundingClientRect().top - 12);
	}, selector);
}

async function waitToday() {
	await page.goto("/");
	await page
		.getByText(m.today.weekPlan, { exact: true })
		.waitFor({ timeout: 120_000 });
}

await signIn(page);
// 4 days a week from this Monday, and a run plan from today.
await send("POST", "/api/programme", {
	daysPerWeek: 4,
	rampWeeks: 3,
	monthsOff: 6,
	startDate: isoOf(monday),
	baselines: {},
});
await send("POST", "/api/running/plan", {
	goal: "5k",
	startDate: todayIso,
	ready: true,
});

// Earlier lifting days this week: the first one missed, the rest done in order.
const boot = (await (
	await page.request.get("/api/bootstrap")
).json()) as Bootstrap;
const planned = [...(boot.programme?.sessions ?? [])].sort(
	(a, b) => a.week - b.week || a.day - b.day,
);
const past = defaultLiftWeekdays(4)
	.map((w) => monday + w)
	.filter((d) => d < today);
{
	const db = new Database(DB);
	const user = db.query("select id from users limit 1").get() as { id: string };
	past.slice(1).forEach((d, i) => {
		const r = planned[i];
		const at = Date.parse(`${isoOf(d)}T16:00:00Z`);
		db.query(
			`insert into session (id, user_id, routine_id, programme_id, title, started_at, ended_at, tz, updated_at, created_at)
			 values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			crypto.randomUUID(),
			user.id,
			r.id,
			boot.programme?.id ?? null,
			r.name,
			at,
			at + 55 * 60_000,
			TZ,
			at,
			at,
		);
	});
	db.close();
}
const restDay = !defaultLiftWeekdays(4).includes(weekday(today));

// ---- Today: rest day (or the session due) and the week strip. --------------------------
await both(async () => {
	await waitToday();
	await shot(page, restDay ? "01-today-rest-day" : "01-today-lift-day");
	await toTop("#week-plan");
	await shot(page, "02-today-week-strip");
	// Move the next session: the sheet with the free days.
	await page
		.locator("#week-plan")
		.locator("xpath=..")
		.locator("button")
		.first()
		.click();
	const free = page.getByRole("dialog").getByRole("button").first();
	await free.waitFor();
	await free.click();
	await shot(page, "03-today-move-session");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
});

// ---- Train anyway: the logger with Start rest, then resting after a set. ----------------
lang = "en";
m = en;
await send("PUT", "/api/me", { locale: "en" });
await waitToday();
if (restDay)
	await page.getByRole("button", { name: m.today.trainAnyway }).click();
await page.getByRole("button", { name: m.today.start }).first().click();
await page.getByRole("button", { name: m.readiness.skip }).click();
await page.waitForURL("**/workout");
await both(async () => {
	await page.goto("/workout");
	await page
		.getByRole("button", { name: m.timer.start })
		.first()
		.waitFor({ timeout: 120_000 });
	await shot(page, "04-logger-start-rest");
});
lang = "en";
m = en;
await send("PUT", "/api/me", { locale: "en" });
await page.goto("/workout");
await page
	.getByRole("button", { name: en.workout.completeSet.replace("{n}", "1") })
	.first()
	.click();
await both(async () => {
	await page.goto("/workout");
	await page.getByText(m.timer.resting).first().waitFor({ timeout: 60_000 });
	await shot(page, "05-logger-resting");
});

// ---- Finish, then Today: done with a summary and the next session's day. ---------------
await page.getByRole("button", { name: m.workout.finish }).click();
await page.getByRole("button", { name: m.workout.finishConfirm }).click();
await page.waitForTimeout(1500);
await both(async () => {
	await waitToday();
	await page.getByText(m.today.doneToday).waitFor({ timeout: 60_000 });
	await shot(page, "06-today-done");
});

await browser.close();
