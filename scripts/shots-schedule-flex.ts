// Screenshots of missed-session moves and extra workouts at iPhone size, in English and Swedish:
// the week strip with a missed day, the move sheet for it, the add-a-workout sheet, today's
// extra workout and the week's extras, then a health week with its add-a-session sheet.
// Run via scripts/shots.sh with SHOTS_SCRIPT=scripts/shots-schedule-flex.ts, Tuesday to Saturday
// (Monday's session is then missed).

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { defaultHealthProfile } from "../src/engine/health/profile.ts";
import { dayOf, isoOf, weekday, weekOf } from "../src/engine/run/days.ts";
import { en } from "../src/i18n/en.ts";
import type { Messages } from "../src/i18n/index.ts";
import { sv } from "../src/i18n/sv.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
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
if (today === monday || today >= monday + 6)
	throw new Error("run this Tuesday to Saturday");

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

const named = (day: number) =>
	new RegExp(
		`^${new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", {
			weekday: "long",
			timeZone: "UTC",
		}).format(day * 86_400_000)}`,
		"i",
	);
const short = (day: number) =>
	new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", {
		weekday: "short",
		timeZone: "UTC",
	}).format(day * 86_400_000);
const strip = () => page.locator("#week-plan").locator("xpath=..");

await signIn(page);
// 4 days a week from this Monday (Mon, Tue, Thu, Fri); nothing done yet.
await send("POST", "/api/programme", {
	daysPerWeek: 4,
	rampWeeks: 3,
	monthsOff: 6,
	startDate: isoOf(monday),
	baselines: {},
});

// ---- The week strip with missed days, and the move sheet for Monday's. ---------------
await both(async () => {
	await waitToday();
	await toTop("#week-plan");
	await shot(page, "01-week-missed");
	await strip()
		.getByRole("button", { name: named(monday) })
		.click();
	const dialog = page.getByRole("dialog");
	await dialog.getByText(m.today.moveMissedTitle).waitFor();
	await dialog.getByRole("button", { name: named(monday + 6) }).click();
	await shot(page, "02-move-missed");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
});

// ---- The add-a-workout sheet: a day from today on and the week's sessions. -----------
await both(async () => {
	await waitToday();
	await page.getByRole("button", { name: m.today.extraAdd }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByText(m.today.extraAddTitle).waitFor();
	await dialog.getByRole("button", { name: short(monday + 6) }).click();
	await dialog
		.getByRole("button")
		.filter({ hasText: m.today.extraNext })
		.click();
	await shot(page, "03-extra-add");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
});

// ---- An extra workout today and one on Sunday: today's card and the week's list. -----
await send("POST", "/api/programme/extras", { date: todayIso, slot: 1 });
await send("POST", "/api/programme/extras", {
	date: isoOf(monday + 6),
	slot: 2,
});
await both(async () => {
	await waitToday();
	await page.getByText(m.today.extraToday).first().waitFor();
	await toTop("main h2");
	await shot(page, "04-extra-today");
	await toTop("#week-plan");
	await shot(page, "05-extras-week");
});

// ---- A health week: the add-a-session sheet. -----------------------------------------
const { onboardedAt: _o, ...profile } = {
	...defaultHealthProfile(Date.now()),
	days: [0, 2, 4, 5],
	minutes: 45,
	tz: TZ,
};
const { at: _a, ...screen } = profile.screen;
await send("PUT", "/api/goal", {
	goal: "health",
	health: { ...profile, screen },
});
await both(async () => {
	await page.goto("/");
	await page
		.getByText(m.health.today.nextUp, { exact: true })
		.first()
		.waitFor({ timeout: 120_000 });
	await page.getByRole("button", { name: m.health.week.add }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByText(m.health.week.addTitle).first().waitFor();
	await dialog
		.getByRole("button", { name: m.health.targets.strength, exact: true })
		.click();
	await dialog
		.getByRole("button", { name: m.health.weekday[6], exact: true })
		.click();
	await shot(page, "06-health-add");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
});
await send("POST", "/api/week/items", {
	kind: "mobility",
	day: weekday(today),
});
await both(async () => {
	await page.goto("/");
	await page.getByText(m.health.week.title, { exact: true }).waitFor();
	await toTop("#week");
	await shot(page, "07-health-week-extra");
});

await browser.close();
