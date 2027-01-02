// Screenshots of a gym day at iPhone size: the focus question, the schedule step without and with a gym day, what Today
// plans when today is the gym day, the workout it starts and the week. Run via scripts/shots.sh
// with SHOTS_SCRIPT=scripts/shots-health-gym.ts. LANGS=sv limits it to one language.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import {
	CAN_DO,
	defaultHealthProfile,
	type HealthProfile,
} from "../src/engine/health/profile.ts";
import { en } from "../src/i18n/en.ts";
import { sv } from "../src/i18n/sv.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
const LANGS = (process.env.LANGS ?? "sv en").split(" ");
mkdirSync(OUT, { recursive: true });
const TZ = "Europe/Stockholm";

const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM || undefined,
});
const context = await browser.newContext({
	baseURL: BASE,
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 2,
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

async function put(url: string, data: unknown) {
	const r = await page.request.put(url, {
		headers: { origin: new URL(BASE).origin },
		data,
	});
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
}

/** Made-up answers: the gym today and home days around it, dumbbells 4/6/12 kg, 45 minutes. */
const weekday = (new Date().getDay() + 6) % 7;
const days = [-3, -1, 0, 1].map((n) => (weekday + n + 7) % 7).sort();

function saveGoal(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(Date.now());
	const { onboardedAt: _o, ...rest } = {
		...p,
		activity: { days: 2, minutes: 20, strengthDays: 0, walk30: "yes" },
		equipment: {
			...p.equipment,
			items: ["dumbbells", "mat"],
			dumbbellsKg: [4, 6, 12],
			gym: "occasionally",
		},
		days,
		gymDays: [weekday],
		minutes: 45,
		canDo: [...CAN_DO],
		focus: "glutes",
		tz: TZ,
		...over,
	} as HealthProfile;
	const { at: _a, ...screen } = rest.screen;
	return put("/api/goal", {
		goal: "health",
		health: { ...rest, screen },
		reviewed: ["screen", "pregnancy"],
	});
}

await signIn(page);
for (const lang of LANGS) {
	const m = lang === "sv" ? sv : en;
	const shot = async (name: string, fullPage = false) => {
		await page.waitForTimeout(700);
		const file = join(OUT, `${name}-${lang}-${THEME}.png`);
		const style = fullPage
			? "div.fixed.bottom-0.z-30 { position: static !important; }"
			: undefined;
		await page.screenshot({ path: file, fullPage, style });
		console.log(file);
	};
	await put("/api/me", { locale: lang });
	const today = async () => {
		await page.goto("/");
		await page
			.getByText(m.health.today.nextUp, { exact: true })
			.first()
			.waitFor({ timeout: 120_000 });
	};
	await saveGoal({ gymDays: [] });
	// Today first: the form starts from the browser's own copy of her answers.
	await today();
	await page.goto("/onboarding?step=6");
	await page
		.getByText(m.health.onboarding.start.focusHint)
		.first()
		.waitFor({ timeout: 120_000 });
	await shot("gym-00-focus", true);
	await page.goto("/onboarding?step=7");
	await page
		.getByText(m.health.onboarding.schedule.gymNoDay)
		.first()
		.waitFor({ timeout: 120_000 });
	await shot("gym-01-schedule-no-day", true);

	await saveGoal();
	await today();
	await page
		.getByText(m.health.today.gymTitle, { exact: true })
		.first()
		.waitFor({ timeout: 60_000 });
	await shot("gym-02-today", true);
	// The workout is then open, so only the first language starts it.
	if (lang !== LANGS[0]) continue;
	await page
		.getByRole("button", { name: m.health.today.start })
		.first()
		.click();
	await page.waitForURL("**/workout**", { timeout: 60_000 });
	await page.waitForTimeout(1500);
	await shot("gym-03-workout", true);
	// "How hard was it?" once the first exercise is done, and the scale in a set's menu.
	const card = page.locator("main section[aria-label]").first();
	const tick = card.locator(
		`button[aria-label^="${m.workout.completeSet.replace("{n}", "")}"]`,
	);
	while (await tick.count()) await tick.first().click();
	await card
		.getByRole("button", { name: m.workout.quick.good, exact: true })
		.waitFor();
	await shot("gym-04-rating");
	await card
		.getByText(`${m.common.rir.replace("{n}", "").trim()}?`)
		.first()
		.click();
	await shot("gym-05-set-menu");
}
await browser.close();
