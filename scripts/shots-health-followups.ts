// Screenshots of the Health & energy follow-ups at iPhone size, in English and Swedish: the
// show/hide switches and the home-only gym section in Settings, the walk-run path in her week
// (setup prompt, run setup, runs in the queue, the pain check-in, held runs in the light plan),
// the Run tab hidden, and the reminder cards on Today. Run via scripts/shots.sh with
// SHOTS_SCRIPT=scripts/shots-health-followups.ts; SHOTS_DB (set by shots.sh) is the throwaway
// database, used only to move answer dates back so the reminders come due.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "../src/engine/health/profile.ts";
import { en } from "../src/i18n/en.ts";
import type { Messages } from "../src/i18n/index.ts";
import { sv } from "../src/i18n/sv.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
const DB = process.env.SHOTS_DB;
if (!DB) throw new Error("SHOTS_DB is not set (run via scripts/shots.sh)");
mkdirSync(OUT, { recursive: true });
const TZ = "Europe/Stockholm";
const DAY = 86_400_000;

let lang = "en";
let m: Messages = en;
async function shot(page: Page, name: string, fullPage = false) {
	await page.waitForTimeout(600);
	const file = join(OUT, `${name}-${lang}-${THEME}.png`);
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
const today = () =>
	new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(Date.now());

const NO = {
	heart: false,
	chest_pain: false,
	dizziness: false,
	chronic: false,
	medication: false,
	joint: false,
	supervised: false,
};

/** Her answers: home training only, every day free, on the walk-run path. */
function answers(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(Date.now());
	const { onboardedAt: _o, ...rest } = {
		...p,
		activity: { days: 3, minutes: 30, strengthDays: 1, walk30: "yes" },
		equipment: { ...p.equipment, items: ["bands", "mat"], bands: ["medium"] },
		days: [0, 1, 2, 3, 4, 5, 6],
		minutes: 45,
		runPath: true,
		tz: TZ,
		...over,
	} as HealthProfile;
	const { at: _a, ...screen } = { ...rest.screen, answers: NO, ...over.screen };
	return { ...rest, screen };
}
const saveGoal = (over: Partial<HealthProfile> = {}) =>
	send("PUT", "/api/goal", {
		goal: "health",
		health: answers(over),
		reviewed: ["screen", "pregnancy"],
	});

/** Move her stored answer dates back (the dev server reads the profile on every request). */
function backdate(edit: (p: HealthProfile) => HealthProfile) {
	const db = new Database(DB);
	const row = db.query("select user_id, health from user_profile").get() as {
		user_id: string;
		health: string;
	};
	const p = edit(JSON.parse(row.health) as HealthProfile);
	db.query("update user_profile set health = ? where user_id = ?").run(
		JSON.stringify(p),
		row.user_id,
	);
	// Drop the stored week so Today plans it again from the edited answers.
	db.query("delete from plan_week where user_id = ?").run(row.user_id);
	db.close();
}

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

async function waitToday() {
	await page.goto("/");
	await page
		.getByText(m.health.today.nextUp, { exact: true })
		.first()
		.waitFor({ timeout: 120_000 });
}

/** Scroll so the element is at the top of the viewport (under the page padding). */
async function toTop(selector: string) {
	await page.locator(selector).first().scrollIntoViewIfNeeded();
	await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (el) window.scrollBy(0, el.getBoundingClientRect().top - 12);
	}, selector);
}

async function toText(text: string) {
	const el = page.getByText(text, { exact: true }).first();
	await el.scrollIntoViewIfNeeded();
	const box = await el.boundingBox();
	if (box) await page.evaluate((y) => window.scrollBy(0, y - 80), box.y);
}

await signIn(page);
await saveGoal();
await send("PUT", "/api/checkins", {
	date: today(),
	energy: 4,
	mood: 4,
	sleep: 3,
	ill: "none",
});

// ---- Settings: the show/hide switches and the gym section for a home-only user. ----------
await both(async () => {
	await page.goto("/settings");
	await page.locator("#show").waitFor({ timeout: 120_000 });
	await toTop("#show");
	await shot(page, "01-settings-show");
	await toTop("#gym");
	await shot(page, "02-settings-gym-home");
});

// ---- The walk-run path before the run plan starts: the prompt, then the run setup. -------
await both(async () => {
	await waitToday();
	await toText(m.health.today.runSetupTitle);
	await shot(page, "03-today-run-setup");
	await page.goto("/run/setup");
	await page.waitForTimeout(1500);
	await shot(page, "04-run-setup", true);
});

// ---- With the run plan: runs in her week, then one logged and its pain check-in. ---------
await send("POST", "/api/running/plan", {
	goal: "5k",
	startDate: today(),
	ready: true,
});
type Q = { id: string; kind: string; done?: boolean; run?: { key: string } };
const queue = async () =>
	(
		(await (await page.request.get("/api/bootstrap")).json()) as {
			health: { queue: Q[] };
		}
	).health.queue;
const q0 = await queue();
await both(async () => {
	await waitToday();
	await toTop("#week");
	await shot(page, "05-week-runs");
	// A run's sheet: the link to the run plan, no move or skip.
	const i = q0.findIndex((q) => q.kind === "run" && !q.done);
	if (i >= 0) {
		await page
			.locator("section[aria-labelledby=week] > ul > li")
			.nth(i)
			.getByRole("button")
			.click();
		await page.getByRole("dialog").waitFor();
		await shot(page, "06-run-sheet");
		await page.keyboard.press("Escape");
	}
});
// ---- A sick day with a run today: the run is off, with the reason. ------------------------
const next = q0.find((q) => q.kind === "run" && !q.done);
if (next?.run) {
	await send("POST", `/api/running/planned/${next.run.key}/move`, {
		date: today(),
	});
	await send("PUT", "/api/checkins", {
		date: today(),
		energy: 2,
		mood: 3,
		sleep: 3,
		ill: "below_neck_or_fever",
	});
	await both(async () => {
		await waitToday();
		await toTop("#week");
		await shot(page, "12-week-sick-day");
	});
	// A low day and a head cold: the same three options on /run and in her week.
	for (const [name, c] of [
		["13-low-day", { energy: 1, mood: 2, sleep: 2, ill: "none" }],
		["14-head-cold", { energy: 3, mood: 3, sleep: 3, ill: "above_neck" }],
	] as const) {
		await send("PUT", "/api/checkins", { date: today(), ...c });
		await both(async () => {
			await page.goto("/run");
			await page
				.getByText(m.health.adjust.options.easy_run, { exact: true })
				.waitFor({ timeout: 120_000 });
			await shot(page, `${name}-run`);
			await waitToday();
			const i = (await queue()).findIndex((q) => q.run?.key === next.run?.key);
			await page
				.locator("section[aria-labelledby=week] > ul > li")
				.nth(i)
				.getByRole("button")
				.click();
			await page.getByRole("dialog").waitFor();
			await page.waitForTimeout(800);
			await shot(page, `${name}-today-sheet`);
			await page.keyboard.press("Escape");
		});
	}
	await send("PUT", "/api/checkins", {
		date: today(),
		energy: 4,
		mood: 4,
		sleep: 3,
		ill: "none",
	});
}

const firstRun = q0.find((q) => q.kind === "run");
if (firstRun?.run) {
	await send("POST", "/api/runs", {
		date: `${today()}T07:30`,
		tz: TZ,
		durationMin: 20,
		plannedKey: firstRun.run.key,
	});
}
await both(async () => {
	await waitToday();
	await page.waitForTimeout(1500);
	await shot(page, "07-today-run-checkin", true);
});

// ---- Running hidden: no Run tab, and no runs in her week (walks instead). ----------------
await send("PUT", "/api/settings/ui", { running: false });
await both(async () => {
	await waitToday();
	await shot(page, "08-today-running-hidden");
	await toTop("#week");
	await shot(page, "08b-week-running-hidden");
});
await send("PUT", "/api/settings/ui", { running: true });

// ---- The light plan holds the runs: walks of the same minutes. ----------------------------
await saveGoal({
	screen: {
		...defaultHealthProfile(0).screen,
		answers: { ...NO, chronic: true },
		cleared: "no",
	},
});
await both(async () => {
	await waitToday();
	await toTop("#week");
	await shot(page, "09-week-held");
});

// ---- Reminders: a year since the screen (in the light plan), a pregnancy answer from four
// weeks ago; then a due date that has passed.
await saveGoal({
	screen: {
		...defaultHealthProfile(0).screen,
		answers: { ...NO, chronic: true },
		cleared: "no",
	},
	pregnancy: {
		status: "pregnant",
		since: null,
		due: new Date(Date.now() + 100 * DAY).toISOString().slice(0, 10),
	},
});
backdate((p) => ({
	...p,
	screen: { ...p.screen, at: Date.now() - 370 * DAY },
	pregnancy: {
		...p.pregnancy,
		since: new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10),
	},
}));
await both(async () => {
	await waitToday();
	await shot(page, "10-today-reminders", true);
});
await saveGoal({
	pregnancy: {
		status: "pregnant",
		since: null,
		due: new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10),
	},
});
await both(async () => {
	await waitToday();
	await shot(page, "11-today-birth-reminder");
});

await browser.close();
