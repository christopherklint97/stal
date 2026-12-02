// Screenshots of the prefilled weights in the logger at iPhone size, in English and Swedish:
// every set starts with a weight and a hint saying where it came from (the engine's suggestion,
// an estimate from a related lift, last time, the previous set, or the lightest load). Run via
//   SHOTS_SCRIPT=scripts/shots-weights.ts ./scripts/shots.sh <out-dir>
// The seeded history is a comeback programme with no baselines and one upper-body session
// logged (Upper 1), so Upper 2 opens with lifts that have no history of their own.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";
import { en } from "../src/i18n/en.ts";
import { format, type Messages } from "../src/i18n/index.ts";
import { sv } from "../src/i18n/sv.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
mkdirSync(OUT, { recursive: true });
const TZ = "Europe/Stockholm";
const DAY = 86_400_000;

let seq = 0;
const uid = () => `shot-${Date.now().toString(36)}-${(seq++).toString(36)}`;

let lang = "en";
let m: Messages = en;
async function shot(page: Page, name: string) {
	await page.waitForTimeout(600);
	const file = join(OUT, `weights-${name}-${lang}-${THEME}.png`);
	await page.screenshot({ path: file });
	console.log(file);
}

/** Scroll an exercise card near the top of the viewport. */
async function scrollTo(card: Locator) {
	await card.evaluate((el) => {
		const y = el.getBoundingClientRect().top + window.scrollY - 70;
		window.scrollTo(0, y);
	});
}

type Lift = [exerciseId: string, kg: number, reps: number[]];
type Routine = {
	id: string;
	name: string;
	week: number;
	day: number;
	programmeId: string | null;
};

/** One finished session of a programme day, sets logged without RIR (as the owner logs). */
function session(at: number, routine: Routine, lifts: Lift[]) {
	const s = {
		id: uid(),
		routineId: routine.id,
		programmeId: routine.programmeId,
		title: routine.name,
		startedAt: at,
		endedAt: at + 3_600_000,
		tz: TZ,
		notes: "",
		sessionRpe: null,
		updatedAt: at,
		deletedAt: null,
	};
	const ops: unknown[] = [{ opId: uid(), kind: "session", row: s }];
	lifts.forEach(([exerciseId, kg, reps], position) => {
		const entry = {
			id: uid(),
			sessionId: s.id,
			exerciseId,
			position,
			supersetGroup: null,
			restSeconds: 120,
			notes: "",
			replacedExerciseId: null,
			targetSets: null,
			targetRepMin: null,
			targetRepMax: null,
			targetRir: null,
			targetLoadKg: null,
			updatedAt: at,
			deletedAt: null,
		};
		ops.push({ opId: uid(), kind: "entry", row: entry });
		reps.forEach((r, j) => {
			const done = at + (position * 4 + j + 1) * 180_000;
			ops.push({
				opId: uid(),
				kind: "set",
				row: {
					id: uid(),
					sessionId: s.id,
					sessionExerciseId: entry.id,
					exerciseId,
					position: j,
					setType: "working",
					weightKg: kg,
					reps: r,
					rpe: null,
					rir: null,
					completedAt: done,
					notes: "",
					targetReps: null,
					targetWeightKg: null,
					targetRir: null,
					updatedAt: done,
					deletedAt: null,
				},
			});
		});
	});
	return ops;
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

await signIn(page);
await page.goto("/");
await page
	.getByRole("button", { name: m.today.emptyWorkout })
	.waitFor({ timeout: 120_000 });
await send("PUT", "/api/goal", { goal: "strength" });

// A 4-day comeback programme with no baselines, Upper 1 and Lower 1 done.
const start = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(
	Date.now() - 3 * DAY,
);
await send("POST", "/api/programme", {
	daysPerWeek: 4,
	rampWeeks: 3,
	monthsOff: 6,
	startDate: start,
	baselines: {},
});
const { programme, user } = (await (
	await page.request.get("/api/bootstrap")
).json()) as { programme: { sessions: Routine[] }; user: { id: string } };
const week1 = programme.sessions
	.filter((r) => r.week === 1)
	.sort((a, b) => a.day - b.day);
const now = Date.now();
await send("POST", "/api/sync", {
	userId: user.id,
	ops: [
		...session(now - 3 * DAY, week1[0], [
			["Barbell_Bench_Press_-_Medium_Grip", 50, [8, 8]],
			["Bent_Over_Barbell_Row", 40, [10, 10]],
			["Wide-Grip_Lat_Pulldown", 45, [12, 12]],
			["Side_Lateral_Raise", 14, [15, 15]],
			["Triceps_Pushdown_-_Rope_Attachment", 10, [15, 15]],
			["Hammer_Curls", 16, [12, 12]],
		]),
		// Lower 1 marked done with nothing logged: no lower-body history at all.
		...session(now - 2 * DAY, week1[1], []),
	],
});

/** Add an exercise from the picker by name. */
async function add(name: string) {
	await page.getByRole("button", { name: m.workout.addExercise }).click();
	await page.getByLabel(m.exercises.search).fill(name);
	await page
		.getByRole("dialog")
		.locator("button", { has: page.getByText(name, { exact: true }) })
		.first()
		.click();
	await page.waitForTimeout(400);
}

/**
 * Upper 2 in the current language (the reasons are written when the session starts): start it,
 * skip the check-in, add a lift logged last time and one with nothing related (leg extensions), shoot, then type
 * a weight on bench set 1 so set 2 follows it as the previous set. Discarded afterwards.
 */
async function upper2() {
	await page.goto("/");
	await page.getByRole("button", { name: m.today.start }).first().click();
	const skip = page.getByRole("button", { name: m.readiness.skip });
	if (await skip.isVisible({ timeout: 3000 }).catch(() => false))
		await skip.click();
	await page.waitForURL(`${BASE}/workout`);
	const label = (n: number) => format(m.workout.completeSet, { n });
	await page
		.getByRole("button", { name: label(1) })
		.first()
		.waitFor();
	await add("Side Lateral Raise");
	await add("Leg Extensions");
	// Cards in order: press, bench, cable row, face pull, curl, triceps, lateral raise, leg extensions.
	const card = (i: number) => page.locator("section[aria-label]").nth(i);
	await page.evaluate(() => window.scrollTo(0, 0));
	await shot(page, "01-estimate-suggested");
	await scrollTo(card(2));
	await shot(page, "02-estimates");
	await scrollTo(card(6));
	await shot(page, "03-last-lightest");
	await card(1)
		.getByLabel(format(m.workout.weightOf, { n: 1 }))
		.fill("45");
	await page.waitForTimeout(400);
	await scrollTo(card(1));
	await shot(page, "04-previous-set");
	await page
		.getByRole("button", { name: m.workout.finish, exact: true })
		.click();
	await page.getByRole("button", { name: m.workout.discard }).click();
	await page.waitForURL(`${BASE}/`);
}

await upper2();
lang = "sv";
m = sv;
await send("PUT", "/api/me", { locale: "sv" });
await upper2();

await browser.close();
