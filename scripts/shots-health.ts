// Screenshots of the Health & energy goal at iPhone size, in English and Swedish: onboarding
// with the health screen, the check-in, Next up and its 10-minute version, the week queue and
// targets, an activity, a low day, and band / body-weight sets in the logger. Run via
// scripts/shots.sh with SHOTS_SCRIPT=scripts/shots-health.ts (COACH_FIXTURES=1 for the coach).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { en } from "../src/i18n/en.ts";
import type { Messages } from "../src/i18n/index.ts";
import { sv } from "../src/i18n/sv.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
mkdirSync(OUT, { recursive: true });

let lang = "en";
async function shot(page: Page, name: string, fullPage = false) {
	await page.waitForTimeout(600);
	const file = join(OUT, `${name}-${lang}-${THEME}.png`);
	// A full-page capture would paint the fixed tab bar mid-page; put it at the end instead.
	const style = fullPage
		? "div.fixed.bottom-0.z-30 { position: static !important; }"
		: undefined;
	await page.screenshot({ path: file, fullPage, style });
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
const write = { headers: { origin: new URL(BASE).origin } };
const put = async (url: string, data: unknown) => {
	const r = await page.request.put(url, { ...write, data });
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
	return r.json();
};
const today = () =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" }).format(
		Date.now(),
	);
const fill = (s: string, vars: Record<string, string | number>) =>
	s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));

async function language(locale: "en" | "sv") {
	lang = locale;
	await put("/api/me", { locale });
}

async function waitToday(m: Messages) {
	await page.goto("/");
	await page
		.getByText(m.health.today.nextUp, { exact: true })
		.first()
		.waitFor({ timeout: 120_000 });
}

/** A Health & energy logger session from Today; returns once the first set is on screen. */
async function openLogger(m: Messages, tenMinute: boolean) {
	// "Short version · {n} min"; not there when the whole session is as quick.
	const short = page.getByRole("button", {
		name: new RegExp(`^${m.health.today.shortVersion.split("{n}")[0]}`),
	});
	const start = page.getByRole("button", {
		name: m.health.today.start,
		exact: true,
	});
	await start.first().waitFor();
	const button = tenMinute && (await short.count()) > 0 ? short : start;
	await button.first().click();
	await page.waitForURL(`${BASE}/workout`);
	await page
		.getByRole("button", { name: fill(m.workout.completeSet, { n: 1 }) })
		.first()
		.waitFor({ timeout: 120_000 });
}

async function loggerShots(m: Messages) {
	// Tick the first set of two exercises and mark the first one "Good".
	const cards = page.locator("main section[aria-label]");
	const n = await cards.count();
	for (let i = 0; i < Math.min(n, 2); i++)
		await cards
			.nth(i)
			.getByRole("button", { name: fill(m.workout.completeSet, { n: 1 }) })
			.click();
	// The rest of the first one, so it asks how hard it was.
	const ticks = cards
		.first()
		.locator(`button[aria-label^="${fill(m.workout.completeSet, { n: "" })}"]`);
	while (await ticks.count()) await ticks.first().click();
	await cards
		.first()
		.getByRole("button", { name: m.workout.quick.good, exact: true })
		.click();
	await page.evaluate(() => window.scrollTo(0, 0));
	await shot(page, "09-logger");
	// A band or body-weight row further down.
	const band = page.getByText(m.health.logger.colBand, { exact: true }).first();
	if (await band.count()) {
		await band.scrollIntoViewIfNeeded();
		await page.evaluate(() => window.scrollBy(0, -120));
		await shot(page, "10-logger-band");
	}
	await shot(page, "11-logger-full", true);
}

async function finishLogger(m: Messages) {
	const done = page.getByRole("button", {
		name: new RegExp(`^${fill(m.workout.completeSet, { n: "\\d+" })}$`),
	});
	while (await done.count()) await done.first().click();
	await page
		.getByRole("button", { name: m.workout.finish, exact: true })
		.click();
	await page.getByRole("button", { name: m.workout.finishConfirm }).click();
	await page.waitForURL(/\/history\//);
}

async function discardLogger(m: Messages) {
	await page
		.getByRole("button", { name: m.workout.finish, exact: true })
		.click();
	await page.getByRole("button", { name: m.workout.discard }).click();
	await page.waitForURL(`${BASE}/`);
}

async function checkin(energy: number, mood: number, sleep: number) {
	await put("/api/checkins", {
		date: today(),
		energy,
		mood,
		sleep,
		ill: "none",
	});
}

async function scrollTo(selector: string) {
	await page.locator(selector).scrollIntoViewIfNeeded();
	await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (el) window.scrollBy(0, el.getBoundingClientRect().top - 12);
	}, selector);
}

await signIn(page);

// ---- English: onboarding through the UI, as the second user would. --------------------
await language("en");
let m: Messages = en;
const o = m.health.onboarding;
await page.goto("/onboarding");
await page.getByText(m.health.goal.title).waitFor({ timeout: 120_000 });
await page
	.getByRole("radio", { name: new RegExp(m.health.goal.health) })
	.click();
await shot(page, "01-goal");
await page.getByRole("button", { name: o.next }).click();
// The health screen: all no, except a joint problem (knee) to show the follow-up.
for (const q of Object.keys(o.screen.q) as (keyof typeof o.screen.q)[])
	await page
		.getByRole("radiogroup", { name: o.screen.q[q] })
		.getByRole("radio", { name: q === "joint" ? o.yes : o.no })
		.click();
await page.getByRole("button", { name: o.regions.knee }).click();
await page
	.getByRole("radiogroup", { name: o.screen.clearedQ })
	.getByRole("radio", { name: o.screen.cleared.yes })
	.click();
await shot(page, "02-screen", true);
// The urgent branch, shown and then undone.
await page
	.getByRole("radiogroup", { name: o.screen.q.chest_pain })
	.getByRole("radio", { name: o.yes })
	.click();
await page.getByText(o.screen.urgentTitle).scrollIntoViewIfNeeded();
await shot(page, "03-screen-urgent");
await page
	.getByRole("radiogroup", { name: o.screen.q.chest_pain })
	.getByRole("radio", { name: o.no })
	.click();
await page.getByRole("button", { name: o.next }).click();
await page.getByRole("button", { name: o.pregnancy.none, exact: true }).click();
await page.getByRole("button", { name: o.next }).click();
await page.getByRole("button", { name: "30-49" }).click();
await page.getByRole("button", { name: "2", exact: true }).first().click();
await page.getByRole("button", { name: "30 min", exact: true }).click();
await page.getByRole("radio", { name: o.activity.strength[1] }).click();
await page.getByRole("button", { name: o.next }).click();
for (const e of ["bands", "dumbbells", "mat"] as const)
	await page.getByRole("button", { name: o.equipment.items[e] }).click();
for (const b of ["light", "medium", "heavy"] as const)
	await page.getByRole("button", { name: o.bands[b], exact: true }).click();
await page.getByLabel(o.equipment.dumbbellsQ).fill("4, 6, 8");
await page.getByRole("radio", { name: o.equipment.gym.occasionally }).click();
await shot(page, "04-equipment", true);
await page.getByRole("button", { name: o.next }).click();
// What she can do today: nothing ticked (scripts/shots-health-start.ts covers it).
await page.getByRole("button", { name: o.next }).click();
await page
	.getByRole("button", { name: m.health.weekday[5], exact: true })
	.click();
await page.getByRole("radio", { name: o.schedule.minutes[45] }).click();
await page
	.getByRole("group", { name: o.schedule.gymDaysQ })
	.getByRole("button", { name: m.health.weekday[2], exact: true })
	.click();
await shot(page, "05-schedule", true);
await page.getByRole("button", { name: o.next }).click();
await page
	.getByRole("button", { name: o.prefs.modality.dancing })
	.first()
	.click();
await page
	.getByRole("group", { name: o.prefs.dislikesQ })
	.getByRole("button", { name: o.prefs.modality.running })
	.click();
await page.getByRole("button", { name: o.next }).click();
await page.getByLabel(o.cues.time).first().fill("07:00");
await page.getByLabel(o.cues.place).first().fill("Living room");
await page.getByRole("button", { name: o.next }).click();
await shot(page, "06-privacy");
await page.getByRole("button", { name: o.finish }).click();

// ---- Today before any training: the check-in, then Next up (strength, with its 10-minute
// version) and the logger. Swedish first, discarded; then English, finished.
await waitToday(m);
await shot(page, "07-today-checkin");

await language("sv");
m = sv;
const s = m.health.onboarding;
await page.goto("/onboarding?step=1");
await page.getByText(m.health.goal.title).waitFor({ timeout: 120_000 });
await shot(page, "01-goal");
await page.goto("/onboarding?step=2");
await page.getByText(s.screen.title).waitFor();
await shot(page, "02-screen", true);
await page
	.getByRole("radiogroup", { name: s.screen.q.chest_pain })
	.getByRole("radio", { name: s.yes })
	.click();
await page.getByText(s.screen.urgentTitle).scrollIntoViewIfNeeded();
await shot(page, "03-screen-urgent");
for (const [step, name] of [
	[5, "04-equipment"],
	[7, "05-schedule"],
	[10, "06-privacy"],
] as const) {
	await page.goto(`/onboarding?step=${step}`);
	await page.getByText(fill(s.step, { n: step, total: 10 })).waitFor();
	await shot(page, name, step !== 10);
}
await waitToday(m);
await shot(page, "07-today-checkin");
await checkin(4, 4, 3);
await waitToday(m);
await page.getByText(m.health.checkin.saved).waitFor();
await page
	.getByText(m.health.today.nextUp, { exact: true })
	.scrollIntoViewIfNeeded();
await shot(page, "08-next-up");
await openLogger(m, true);
await loggerShots(m);
await discardLogger(m);

await language("en");
m = en;
await waitToday(m);
await page
	.getByText(m.health.today.nextUp, { exact: true })
	.scrollIntoViewIfNeeded();
await shot(page, "08-next-up");
await openLogger(m, true);
await loggerShots(m);
await finishLogger(m);

// ---- After a session and a walk: targets, the week, a low day, the coach. ----------------
for (const [locale, msgs] of [
	["en", en],
	["sv", sv],
] as const) {
	await language(locale);
	m = msgs;
	await checkin(4, 4, 3);
	await waitToday(m);
	if (locale === "en") {
		await page.getByRole("button", { name: m.health.activity.add }).click();
		await page.getByLabel(m.health.activity.minutes).fill("30");
		await shot(page, "12-activity");
		await page
			.getByRole("dialog")
			.getByRole("button", { name: m.health.activity.save })
			.click();
		await page.getByText(m.health.activity.logged).waitFor();
	} else {
		await page.getByRole("button", { name: m.health.activity.add }).click();
		await page.getByLabel(m.health.activity.minutes).fill("30");
		await shot(page, "12-activity");
		await page.keyboard.press("Escape");
		await waitToday(m);
	}
	await scrollTo("#targets");
	await shot(page, "13-week-targets");
	await scrollTo("#week");
	await shot(page, "14-week-queue");
	await shot(page, "15-today-full", true);
	// A low day: gentler options first.
	await checkin(1, 2, 2);
	await waitToday(m);
	await page.getByText(m.health.adjust.low).scrollIntoViewIfNeeded();
	await shot(page, "16-low-day");
	// The coach, for a user on the Health & energy goal.
	await page.goto("/coach");
	await page
		.getByRole("button", { name: m.coach.newChat })
		.waitFor({ timeout: 120_000 });
	await page.getByRole("button", { name: m.coach.newChat }).click();
	await page
		.getByLabel(m.coach.placeholder)
		.fill(
			locale === "sv"
				? "Jag har varit så trött den här veckan. Vad ska jag göra i dag?"
				: "I've been so tired this week. What should I do today?",
		);
	await page.getByRole("button", { name: m.coach.send }).click();
	await page.waitForTimeout(4000);
	await shot(page, "17-coach");
}

await browser.close();
