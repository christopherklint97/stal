// Screenshots of the start test at iPhone size, in Swedish and English: "What can you do today?"
// empty and ticked, what Today then plans, and the workout it starts. Run via scripts/shots.sh
// with SHOTS_SCRIPT=scripts/shots-health-start.ts. LANGS=sv limits it to one language.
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

/** Made-up answers: not active, dumbbells 3/5/10 kg, bands and a mat, 30 minutes, every day. */
function saveGoal(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(Date.now());
	const { onboardedAt: _o, ...rest } = {
		...p,
		activity: { days: 0, minutes: 0, strengthDays: 0, walk30: "yes" },
		equipment: {
			...p.equipment,
			items: ["bands", "dumbbells", "mat"],
			bands: ["light", "medium", "heavy"],
			dumbbellsKg: [3, 5, 10],
		},
		days: [0, 1, 2, 3, 4, 5, 6],
		minutes: 30,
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

	const today = async (name: string) => {
		await page.goto("/");
		await page
			.getByText(m.health.today.nextUp, { exact: true })
			.first()
			.waitFor({ timeout: 120_000 });
		await shot(name, true);
	};
	await saveGoal();
	// Today first: the form starts from the browser's own copy of her answers.
	await today("03-today-nothing-ticked");
	await page.goto("/onboarding?step=6");
	const s = m.health.onboarding.start;
	await page
		.getByText(s.title, { exact: true })
		.first()
		.waitFor({ timeout: 120_000 });
	await shot("01-start-empty", true);
	for (const c of CAN_DO) await page.getByLabel(s.canDo[c]).check();
	await page.getByText(s.focus.glutes, { exact: true }).click();
	await shot("02-start-ticked", true);

	await saveGoal({ canDo: [...CAN_DO] });
	await today("04-today-ticked-whole");
	await saveGoal({ canDo: [...CAN_DO], focus: "glutes" });
	await today("05-today-ticked-glutes");

	await page
		.getByRole("button", { name: m.health.today.start })
		.first()
		.click();
	await page.waitForURL("**/workout**", { timeout: 60_000 });
	await page.waitForTimeout(1500);
	await shot("06-workout", true);

	// Nobody began that workout: two days later Today offers the plan, not the old one.
	const later = await context.newPage();
	later.on("dialog", (d) => void d.accept());
	await later.clock.setSystemTime(Date.now() + 2 * 86_400_000);
	await later.goto("/");
	const start = later
		.getByRole("button", { name: m.health.today.start })
		.first();
	await start.waitFor({ timeout: 60_000 });
	await start.click();
	await later.waitForURL("**/workout**", { timeout: 60_000 });
	await later
		.getByRole("button", { name: m.workout.finish })
		.first()
		.waitFor({ timeout: 60_000 });
	console.log("old workout let go:", lang);
	await later.close();
}
await browser.close();
