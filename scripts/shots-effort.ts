// Screenshots of rating sets at iPhone size, in English and Swedish: the logger's one-tap "How
// hard was it?" row once an exercise's working sets are done (and after a tap), then a finished
// workout edited from history (weight, reps and effort per set, the same quick row) and the
// next-time card worked out again from the edits. Run via scripts/shots.sh with
// SHOTS_SCRIPT=scripts/shots-effort.ts.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";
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
async function switchLang(locale: "en" | "sv") {
	lang = locale;
	m = locale === "en" ? en : sv;
	await send("PUT", "/api/me", { locale });
}
async function both(fn: () => Promise<void>) {
	for (const locale of ["en", "sv"] as const) {
		await switchLang(locale);
		await fn();
	}
}
const pattern = (s: string) =>
	new RegExp(
		`^${s.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("{n}", "\\d+")}$`,
	);

/** Scroll so `el` sits near the top of the screen. */
async function toTop(el: Locator, gap = 12) {
	await el.scrollIntoViewIfNeeded();
	const top = await el.evaluate((x) => x.getBoundingClientRect().top);
	await page.evaluate((dy) => window.scrollBy(0, dy), top - gap);
}

const cards = () => page.locator("main section[aria-label]");

/** Fill any empty weight or reps, then tick every set of the exercise. */
async function doAll(card: Locator) {
	for (const [label, value] of [
		[m.workout.weightOf, "20"],
		[m.workout.repsOf, "10"],
	] as const) {
		const inputs = card.getByRole("textbox", { name: pattern(label) });
		for (let i = 0; i < (await inputs.count()); i++) {
			const box = inputs.nth(i);
			if ((await box.inputValue()) === "") {
				const ghost = await box.getAttribute("placeholder");
				await box.fill(ghost && /\d/.test(ghost) ? ghost : value);
			}
		}
	}
	const todo = card.getByRole("button", {
		name: pattern(m.workout.completeSet),
	});
	while ((await todo.count()) > 0) {
		await todo.first().click();
		await page.waitForTimeout(150);
	}
}

await signIn(page);
const todayIso = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(
	Date.now(),
);
await send("POST", "/api/programme", {
	daysPerWeek: 4,
	rampWeeks: 3,
	monthsOff: 6,
	startDate: todayIso,
	baselines: {
		squat: { weightKg: 100, reps: 5, rpe: 8 },
		bench: { weightKg: 80, reps: 5, rpe: 8 },
		deadlift: { weightKg: 130, reps: 5, rpe: 8 },
		ohp: { weightKg: 50, reps: 5, rpe: 8 },
	},
});

// ---- The logger: all working sets of an exercise done, then one tap. --------------------
await switchLang("en");
await page.goto("/");
const train = page.getByRole("button", { name: m.today.trainAnyway });
const start = page.getByRole("button", { name: m.today.start }).first();
await start.or(train).first().waitFor({ timeout: 120_000 });
if (await train.isVisible()) await train.click();
await start.click();
await page.getByRole("button", { name: m.readiness.skip }).click();
await page.waitForURL("**/workout");
await cards().first().waitFor({ timeout: 120_000 });

// English rates the first exercise, Swedish the second (the row is per exercise).
for (const [i, locale, pick] of [
	[0, "en", "good"],
	[1, "sv", "hard"],
] as const) {
	await switchLang(locale);
	await page.goto("/workout");
	const card = cards().nth(i);
	await card.waitFor({ timeout: 120_000 });
	await doAll(card);
	const row = card.getByRole("group", { name: m.workout.quick.q });
	await row.waitFor({ timeout: 30_000 });
	await toTop(card);
	await shot(page, "01-logger-quick");
	await row.getByRole("button", { name: m.workout.quick[pick] }).click();
	await toTop(card);
	await shot(page, "02-logger-quick-rated");
}
// A third exercise done but not rated, to rate later from history.
await switchLang("en");
await page.goto("/workout");
await cards().nth(2).waitFor({ timeout: 120_000 });
await doAll(cards().nth(2));
await page.getByRole("button", { name: m.workout.finish }).click();
await page.getByRole("button", { name: m.workout.finishConfirm }).click();
await page.waitForTimeout(1500);

// ---- History: edit sets after the workout. ---------------------------------------------
const [{ id }] = (await (await page.request.get("/api/sessions")).json()) as {
	id: string;
}[];
await both(async () => {
	await page.goto(`/history/${id}`);
	await page
		.getByRole("button", { name: m.history.edit })
		.click({ timeout: 120_000 });
	await page.waitForTimeout(500);
	await shot(page, "03-history-edit");
	const row = page.getByRole("group", { name: m.workout.quick.q });
	await toTop(row, 380);
	await shot(page, "04-history-edit-quick");
});

// Edit in English: the first set was heavier and harder, the unrated exercise was hard.
await switchLang("en");
await page.goto(`/history/${id}`);
await page
	.getByRole("button", { name: m.history.edit })
	.click({ timeout: 120_000 });
const weight = page
	.getByRole("textbox", { name: pattern(m.workout.weightOf) })
	.first();
const kg = Number((await weight.inputValue()) || "0");
await weight.fill(String(kg + 5));
await page
	.getByRole("group", { name: m.workout.quick.q })
	.getByRole("button", { name: m.workout.quick.hard })
	.click();
await page.getByRole("button", { name: m.history.editDone }).click();
await page.waitForTimeout(2000);
await both(async () => {
	await page.goto(`/history/${id}`);
	await page
		.getByText(m.adapt.history.edited)
		.first()
		.waitFor({ timeout: 60_000 });
	await shot(page, "05-history-edited");
});

await browser.close();
