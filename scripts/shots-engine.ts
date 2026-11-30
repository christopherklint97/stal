// Screenshots of the adaptive engine and coach screens at iPhone size. Run via
//   SHOTS_SCRIPT=scripts/shots-engine.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>
// With COACH_FIXTURES=1 the coach answers from scripted replies (no key, no network); without
// it only the "coach is off" screen is captured.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
mkdirSync(OUT, { recursive: true });

const DAY = 86_400_000;
let seq = 0;
const uid = () => `shot-${Date.now().toString(36)}-${(seq++).toString(36)}`;

async function shot(page: Page, name: string) {
	await page.waitForTimeout(500);
	const file = join(OUT, `${name}-${THEME}.png`);
	await page.screenshot({ path: file });
	console.log(file);
}

/** Scroll an element to the top of the viewport (below the safe area) and shoot. */
async function shotAt(page: Page, name: string, selector: string) {
	await page
		.locator(selector)
		.first()
		.evaluate((el) => {
			const y = el.getBoundingClientRect().top + window.scrollY - 12;
			window.scrollTo(0, y);
		});
	await shot(page, name);
	await page.evaluate(() => window.scrollTo(0, 0));
}

type Lift = [exerciseId: string, kg: number, reps: number[]];

/** One logged session `at` ms, optionally with a readiness check-in (sleep, soreness, stress). */
function session(
	at: number,
	lifts: Lift[],
	checkin?: [number, number, number],
	routine?: { id: string; name: string; programmeId: string | null },
) {
	const s = {
		id: uid(),
		routineId: routine?.id ?? null,
		programmeId: routine?.programmeId ?? null,
		title: routine?.name ?? "Training",
		startedAt: at,
		endedAt: at + 3_600_000,
		tz: "Europe/Stockholm",
		notes: "",
		sessionRpe: null,
		readinessSleep: checkin?.[0] ?? null,
		readinessSoreness: checkin?.[1] ?? null,
		readinessStress: checkin?.[2] ?? null,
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
			restSeconds: 150,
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
					rir: 2,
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

const SQUAT = "Barbell_Squat";
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

type Programme = {
	weeks: { week: number; phase: string }[];
	sessions: {
		id: string;
		name: string;
		week: number;
		day: number;
		programmeId: string | null;
	}[];
};

/**
 * Bench and squat stuck at the same numbers for nine weeks (a plateau and a flat e1RM): six
 * weekly sessions before the programme, then its ramp-in sessions, the last three with poor
 * check-ins (low readiness), so two signals agree on a deload once the build phase starts.
 * One more session today fills this week's volume heatmap.
 */
function seed(programme: Programme): unknown[] {
	const now = Date.now();
	const monday = new Date(now);
	monday.setHours(0, 0, 0, 0);
	monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
	const today = Math.max(monday.getTime() + 600_000, now - 2 * 3_600_000);
	const flat: Lift[] = [
		[SQUAT, 100, [5, 5, 5]],
		[BENCH, 80, [5, 5, 5]],
	];
	const low: [number, number, number] = [2, 4, 4];
	const ops: unknown[] = [];
	for (let w = 9; w >= 4; w--) ops.push(...session(now - w * 7 * DAY, flat));
	const ramp = new Set(
		programme.weeks.filter((w) => w.phase === "ramp_in").map((w) => w.week),
	);
	const rampSessions = programme.sessions
		.filter((r) => ramp.has(r.week))
		.sort((a, b) => a.week - b.week || a.day - b.day);
	rampSessions.forEach((r, i) => {
		const left = rampSessions.length - i;
		ops.push(
			...session(
				now - (left * 2 + 1) * DAY,
				r.day % 2 === 1
					? [...flat, ["Bent_Over_Barbell_Row", 70, [8, 8]]]
					: [...flat, ["Romanian_Deadlift", 90, [8, 8]]],
				left <= 3 ? low : undefined,
				r,
			),
		);
	});
	ops.push(
		...session(
			today,
			[
				[BENCH, 80, [5, 5, 5, 5]],
				["Wide-Grip_Lat_Pulldown", 60, [10, 10, 10, 10]],
				["Bent_Over_Barbell_Row", 70, [8, 8, 8]],
				["Side_Lateral_Raise", 10, [15, 15, 15]],
				["Dumbbell_Bicep_Curl", 14, [10, 10, 10]],
				[SQUAT, 100, [5, 5, 5]],
			],
			low,
		),
	);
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
	timezoneId: "Europe/Stockholm",
});
await context.addInitScript(
	(theme) => localStorage.setItem("stal-theme", theme),
	THEME,
);
const page = await context.newPage();
page.on("dialog", (d) => void d.accept());
await signIn(page);
const write = { headers: { origin: new URL(BASE).origin } };

// API requests share the page's session cookie.
await page.goto("/");
await page.getByText("No programme yet").waitFor({ timeout: 120_000 });
const coach = (await (await page.request.get("/api/coach")).json()) as {
	enabled: boolean;
};
if (!coach.enabled) {
	await page.goto("/coach");
	await page.getByText("The coach is off").waitFor();
	await shot(page, "p2-14-coach-missing-key");
	await browser.close();
	process.exit(0);
}

// Programme, then the seeded history.
await page.goto("/programme/new");
await page.getByRole("radio", { name: "4" }).click();
await page.getByRole("radio", { name: "2 weeks" }).click();
await page.getByLabel("Squat kg").fill("100");
await page.getByLabel("Squat Reps").fill("5");
await page.getByLabel("Squat RPE").fill("8");
await page.getByLabel("Bench press kg").fill("80");
await page.getByLabel("Bench press Reps").fill("5");
await page.getByRole("button", { name: "Create programme" }).click();
await page.waitForURL(`${BASE}/`);
const { programme, user } = (await (
	await page.request.get("/api/bootstrap")
).json()) as { programme: Programme; user: { id: string } };
const res = await page.request.post("/api/sync", {
	...write,
	data: { ops: seed(programme), userId: user.id },
});
if (!res.ok()) throw new Error(`seed failed: ${res.status()}`);
await page.reload();

// Today: deload banner, the next session with reasons, the plateau card.
await page.getByText("Time for a deload week?").waitFor();
await shot(page, "p2-01-deload-banner");
await shotAt(page, "p2-02-next-session-reasons", "a[href='/programme']");
await page
	.getByText(/has stalled/)
	.first()
	.waitFor();
await shotAt(page, "p2-03-plateau", "h2:text-matches('has stalled')");

// Readiness check-in before starting.
await page.getByRole("button", { name: "Start workout" }).first().click();
const sheet = page.getByRole("dialog");
await sheet
	.getByRole("radiogroup", { name: "Sleep" })
	.getByRole("radio", { name: "2" })
	.click();
await sheet
	.getByRole("radiogroup", { name: "Soreness" })
	.getByRole("radio", { name: "4" })
	.click();
await sheet
	.getByRole("radiogroup", { name: "Stress" })
	.getByRole("radio", { name: "4" })
	.click();
await sheet.getByText("Low readiness today").waitFor();
await shot(page, "p2-04-readiness-checkin");
await sheet.getByRole("button", { name: "Start workout" }).click();
await page.waitForURL(`${BASE}/workout`);
await page.getByRole("button", { name: "Complete set 1" }).first().waitFor();
await shot(page, "p2-05-logger-reason");

// Finish with the soreness/pump check-in.
await page.getByRole("button", { name: "Complete set 1" }).first().click();
await page.getByRole("button", { name: "Finish", exact: true }).click();
await page.getByText("How did it feel?").click();
const fin = page.getByRole("dialog");
await fin.getByRole("radio", { name: "Mild" }).first().click();
await fin.getByRole("radio", { name: "Moderate" }).nth(1).click();
await shot(page, "p2-06-finish-checkin");
await fin.getByRole("button", { name: "Finish and save" }).click();
await page.waitForURL(/\/history\//);

// Programme: heatmap and planned vs done.
await page.goto("/programme");
await page.getByText("Weekly volume").waitFor();
await page
	.getByText(/Chest|Back/)
	.first()
	.waitFor();
await shotAt(page, "p2-07-volume-heatmap", "#volume");
await shotAt(page, "p2-08-planned-vs-actual", "h2:text-is('Planned vs done')");

// Coach: a plateau question ends in a draft card.
await page.goto("/coach");
await page.getByRole("button", { name: "Why has my bench stalled?" }).click();
await page.getByText("Open draft").waitFor();
await page.waitForTimeout(800);
await shot(page, "p2-09-coach-draft-card");
await page.getByText("Open draft").click();
await page.getByRole("button", { name: "Apply" }).waitFor();
await shot(page, "p2-10-draft-apply-reject");

// A red flag: answered by the fixed safety note, no model call.
await page.goto("/coach");
await page.getByRole("button", { name: "New chat" }).click();
await page
	.getByLabel("Ask the coach…")
	.fill("Sharp pain in my knee when I squat, and it's swollen since yesterday");
await page.getByRole("button", { name: "Send" }).click();
await page.getByText("Safety note").waitFor();
await shot(page, "p2-11-red-flag");

// Weekly review on demand.
await page.goto("/coach/review");
await page.getByRole("button", { name: /Write/ }).click();
await page.getByText("Next week").waitFor();
await shot(page, "p2-12-weekly-review");

await page.goto("/settings");
await page.getByText("Monthly budget (USD)").waitFor();
await shotAt(page, "p2-13-settings-coach", "h2:text-is('Coach')");

await browser.close();
