// Screenshots of "How your plan adapts" at iPhone size, in English and Swedish: the Today card
// and the page before anything has run, "What changed for next time" after a finished workout,
// the page once the rules and the AI coach have run, the review with its source tags, and the
// Health & energy version. Run via
//   SHOTS_SCRIPT=scripts/shots-adapt.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>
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
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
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

/** Scroll an element to the top of the viewport and shoot. */
async function shotAt(page: Page, name: string, selector: string) {
	await page
		.locator(selector)
		.first()
		.evaluate((el) => {
			window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 12);
		});
	await shot(page, name);
	await page.evaluate(() => window.scrollTo(0, 0));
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
async function send(method: "post" | "put", url: string, data: unknown) {
	const r = await page.request[method](url, { ...write, data });
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
	return r.json();
}
async function language(locale: "en" | "sv") {
	lang = locale;
	await send("put", "/api/me", { locale });
}
const CARD = "a[href='/adapt'][aria-label]";
async function today(m: Messages) {
	await page.goto("/");
	await page
		.locator(CARD)
		.getByText(m.adapt.source.rules)
		.first()
		.waitFor({ timeout: 120_000 });
	// Wait for the card's data, not its placeholder.
	await page.locator(CARD).getByText("…").waitFor({ state: "detached" });
}
async function adaptPage(m: Messages, title: string) {
	await page.goto("/adapt");
	await page.getByRole("heading", { name: title }).first().waitFor();
	await page
		.getByRole("heading", { name: m.adapt.ai.title })
		.waitFor({ timeout: 60_000 });
}

await signIn(page);
await language("en");

// 1. A programme, nothing run yet: the card and the page say so.
await send("post", "/api/programme", {
	daysPerWeek: 3,
	rampWeeks: 2,
	monthsOff: 4,
	startDate: iso(Date.now() - 3 * DAY),
	baselines: {
		squat: { weightKg: 100, reps: 5, rpe: 8 },
		bench: { weightKg: 80, reps: 5, rpe: 8 },
		deadlift: { weightKg: 130, reps: 5, rpe: 8 },
		ohp: { weightKg: 50, reps: 5, rpe: 8 },
	},
});
await today(en);
await shotAt(page, "a01-today-card-never-run", CARD);
await adaptPage(en, en.adapt.title);
await shot(page, "a02-adapt-never-run", true);

// 2. A workout through the logger: every set done, then finished.
await page.goto("/");
await page
	.getByRole("button", { name: en.today.start })
	.first()
	.click({ timeout: 120_000 });
await page
	.getByRole("dialog")
	.getByRole("button", { name: en.readiness.start })
	.click();
await page.waitForURL(`${BASE}/workout`);
for (let n = 1; n <= 4; n++) {
	const name = en.workout.completeSet.replace("{n}", String(n));
	await page.waitForTimeout(300);
	for (let i = 0; i < 12; i++) {
		const b = page.getByRole("button", { name, exact: true }).first();
		if (!(await b.isVisible().catch(() => false))) break;
		await b.click();
		await page.waitForTimeout(150);
	}
}
await page
	.getByRole("button", { name: en.workout.finish, exact: true })
	.click();
await page
	.getByRole("dialog")
	.getByRole("button", { name: en.workout.finishConfirm })
	.click();
await page.waitForURL(/\/history\//);
const sessionUrl = new URL(page.url()).pathname;
await page.getByText(en.adapt.history.title).waitFor({ timeout: 60_000 });
await shotAt(page, "a03-next-time", `h2:text-is('${en.adapt.history.title}')`);

// 3. After the workout: the card and the page with what the rules set and checked.
await today(en);
await shotAt(page, "a04-today-card", CARD);
await adaptPage(en, en.adapt.title);
await page.getByText(en.adapt.rules.decided).waitFor();
await shot(page, "a05-adapt-after-workout", true);

// 4. The AI coach: weekly review on, then a review on demand (scripted replies).
const turnOn = page.getByRole("button", { name: en.adapt.ai.turnOnWeekly });
if (await turnOn.isVisible().catch(() => false)) {
	await turnOn.click();
	await page.getByText(en.adapt.ai.weeklyAuto).waitFor();
	await page.getByText(/Next automatic review|Due now/).waitFor();
	await shotAt(
		page,
		"a06-adapt-weekly-on",
		`h2:text-is('${en.adapt.ai.title}')`,
	);
	await page.getByRole("button", { name: en.adapt.ai.runReview }).click();
	await page.waitForURL(/\/coach\/review/);
	await page
		.getByText(en.adapt.source.review)
		.first()
		.waitFor({ timeout: 60_000 })
		.catch(() => {});
	await shot(page, "a07-review-sources");
	await adaptPage(en, en.adapt.title);
	await page.getByText(/Last AI run/).waitFor();
	await shotAt(page, "a08-adapt-ai-ran", `h2:text-is('${en.adapt.ai.title}')`);
}

// 5. The same in Swedish.
await language("sv");
await today(sv);
await shotAt(page, "a04-today-card", CARD);
await adaptPage(sv, sv.adapt.title);
await shot(page, "a05-adapt-after-workout", true);
await page.goto(sessionUrl);
await page.getByText(sv.adapt.history.title).waitFor({ timeout: 60_000 });
await shotAt(page, "a03-next-time", `h2:text-is('${sv.adapt.history.title}')`);

// 6. Health & energy: her week adapts to check-ins and energy, no lifting wording.
await send("put", "/api/goal", {
	goal: "health",
	health: {
		ageBand: "30-49",
		activity: { days: 2, minutes: 30, strengthDays: 1, walk30: "yes" },
		equipment: {
			items: ["bands", "dumbbells", "mat"],
			bands: ["light", "heavy"],
			dumbbellsKg: [4, 6],
			kettlebellsKg: [],
			gym: "occasionally",
		},
		days: [0, 2, 4],
		minutes: 30,
		gymDays: [2],
		tenMinute: true,
		prefs: {
			likes: ["walking"],
			dislikes: ["running"],
			floorOk: true,
			jumpOk: false,
			outdoor: "both",
		},
		runPath: false,
		screen: { answers: null, cleared: null, assessed: false, regions: [] },
		pregnancy: { status: "none", since: null, due: null },
		checkinMode: "daily",
		cues: [],
		detailed: false,
		tz: "Europe/Stockholm",
	},
});
await send("put", "/api/checkins", {
	date: new Intl.DateTimeFormat("sv-SE", {
		timeZone: "Europe/Stockholm",
	}).format(Date.now()),
	energy: 2,
	mood: 3,
	sleep: 2,
	ill: "none",
});
for (const [locale, m] of [
	["en", en],
	["sv", sv],
] as const) {
	await language(locale);
	await today(m);
	await shotAt(page, "a09-health-today-card", CARD);
	await adaptPage(m, m.adapt.weekTitle);
	await shot(page, "a10-health-adapt", true);
}

await browser.close();
