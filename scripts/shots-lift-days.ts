// Screenshots of the lifting-day review fixes at iPhone size, in English and Swedish: a move
// held because it puts heavy legs the day after a run kept on its day, a day moved only this
// week (no "Every week"), and the run settings showing the programme's lifting days read-only.
// Run via scripts/shots.sh with SHOTS_SCRIPT=scripts/shots-lift-days.ts on a Monday to Wednesday.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { dayOf, isoOf, weekOf } from "../src/engine/run/days.ts";
import { en } from "../src/i18n/en.ts";
import type { Messages } from "../src/i18n/index.ts";
import { sv } from "../src/i18n/sv.ts";
import type { RunningDto } from "../src/lib/api-types.ts";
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
// 4 days a week from this Monday (Mon, Tue, Thu, Fri), and a 10k plan from today.
await send("POST", "/api/programme", {
	daysPerWeek: 4,
	rampWeeks: 3,
	monthsOff: 6,
	startDate: isoOf(monday),
	baselines: {},
});
await send("POST", "/api/running/plan", {
	goal: "10k",
	startDate: todayIso,
	startPhase: "continuous",
	ready: true,
});
// His long run kept on Saturday.
const running = (await (
	await page.request.get("/api/running")
).json()) as RunningDto;
const long = running.week?.days
	.flatMap((d) => d.items)
	.flatMap((i) =>
		i.kind === "run" && i.run.type === "long" ? [i.run] : [],
	)[0];
if (!long) throw new Error("no long run this week");
await send("POST", `/api/running/planned/${long.key}/move`, {
	date: isoOf(monday + 5),
});

const named = (day: number) =>
	new RegExp(
		`^${new Intl.DateTimeFormat(lang === "sv" ? "sv-SE" : "en-GB", {
			weekday: "long",
			timeZone: "UTC",
		}).format(day * 86_400_000)}`,
		"i",
	);
const strip = () => page.locator("#week-plan").locator("xpath=..");
async function openMove(from: number, to: number) {
	await waitToday();
	await toTop("#week-plan");
	await strip()
		.getByRole("button", { name: named(from) })
		.click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: named(to) }).click();
	return dialog;
}

// ---- Friday's heavy legs to Sunday, the day after the kept long run: held. -------------
await both(async () => {
	const dialog = await openMove(monday + 4, monday + 6);
	await dialog.getByRole("button", { name: m.today.moveThisWeek }).click();
	await dialog.getByRole("button", { name: m.today.moveAnyway }).waitFor();
	await shot(page, "07-move-held");
	await dialog.getByRole("button", { name: m.today.moveKeep }).click();
	await page.waitForTimeout(400);
});

// ---- Thursday moved to today this week only: that day can't move every week. ----------
await send("PUT", "/api/programme/schedule", {
	from: isoOf(monday + 3),
	to: todayIso,
	every: false,
});
await both(async () => {
	await openMove(today, monday + 6);
	await page.getByText(m.today.moveOneOff).waitFor();
	await shot(page, "08-move-one-off");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
});

// ---- Run settings: the programme's lifting days, read-only. ---------------------------
await both(async () => {
	await page.goto("/run/setup");
	await page
		.getByText(m.run.setup.liftDaysProgramme)
		.waitFor({ timeout: 60_000 });
	await page
		.getByText(m.run.setup.liftDays, { exact: true })
		.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 12));
	await shot(page, "09-run-settings-lift-days");
});

await browser.close();
