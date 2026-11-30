// Screenshots of the main screens at iPhone size, for design review. Run via scripts/shots.sh,
// which starts a dev server on a fresh database for each theme.
//   BASE=http://127.0.0.1:3297 THEME=dark OUT=<dir> bun scripts/shots.ts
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

async function shot(page: Page, name: string, alsoEnd = false) {
	await page.waitForTimeout(400);
	const file = join(OUT, `${name}-${THEME}.png`);
	await page.screenshot({ path: file });
	console.log(file);
	// Long pages: a second viewport shot scrolled to the bottom (full-page captures of a
	// layout with a fixed tab bar come out garbled).
	if (alsoEnd) {
		await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
		await page.waitForTimeout(300);
		const end = join(OUT, `${name}-end-${THEME}.png`);
		await page.screenshot({ path: end });
		await page.evaluate(() => window.scrollTo(0, 0));
		console.log(end);
	}
}

type Bootstrap = {
	programme: { sessions: { exercises: { exerciseId: string }[] }[] } | null;
};

/** Past sessions for an exercise, so ghosts, "last time", the chart and PRs have history. */
function pastSessions(
	exerciseId: string,
	start: number,
	plan: [number, number[]][],
) {
	const ops: unknown[] = [];
	plan.forEach(([kg, reps], i) => {
		const t0 = Date.now() - (plan.length - i) * 7 * DAY + start;
		const session = {
			id: uid(),
			routineId: null,
			programmeId: null,
			title: "Training",
			startedAt: t0,
			endedAt: t0 + 3_600_000,
			tz: "UTC",
			notes: "",
			sessionRpe: null,
			updatedAt: t0,
			deletedAt: null,
		};
		const entry = {
			id: uid(),
			sessionId: session.id,
			exerciseId,
			position: 0,
			supersetGroup: null,
			restSeconds: 180,
			notes: "",
			replacedExerciseId: null,
			targetSets: null,
			targetRepMin: null,
			targetRepMax: null,
			targetRir: null,
			targetLoadKg: null,
			updatedAt: t0,
			deletedAt: null,
		};
		ops.push(
			{ opId: uid(), kind: "session", row: session },
			{ opId: uid(), kind: "entry", row: entry },
		);
		reps.forEach((r, j) => {
			const at = t0 + (j + 1) * 240_000;
			ops.push({
				opId: uid(),
				kind: "set",
				row: {
					id: uid(),
					sessionId: session.id,
					sessionExerciseId: entry.id,
					exerciseId,
					position: j,
					setType: "working",
					weightKg: kg,
					reps: r,
					rpe: null,
					rir: 2,
					completedAt: at,
					notes: "",
					targetReps: null,
					targetWeightKg: null,
					targetRir: null,
					updatedAt: at,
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

// 1. First start: no programme yet.
await page.goto("/");
await page.getByText("No programme yet").waitFor();
await shot(page, "01-empty-state");

// 2. Programme setup with two baselines.
await page.goto("/programme/new");
await page.getByRole("radio", { name: "4" }).click();
await page.getByLabel("Squat kg").fill("100");
await page.getByLabel("Squat Reps").fill("5");
await page.getByLabel("Squat RPE").fill("8");
await page.getByLabel("Bench press kg").fill("80");
await page.getByLabel("Bench press Reps").fill("5");
await shot(page, "02-programme-setup", true);
await page.getByRole("button", { name: "Create programme" }).click();
await page.waitForURL(`${BASE}/`);

// 3. History for the first two exercises of the next session, then reload so the phone has it.
const boot = (await (
	await page.request.get("/api/bootstrap")
).json()) as Bootstrap;
const [first, second] = boot.programme?.sessions[0].exercises ?? [];
const ops = [
	...pastSessions(first.exerciseId, 0, [
		[60, [8, 8, 8]],
		[65, [8, 8, 7]],
		[67.5, [8, 8, 8]],
		[70, [8, 7, 7]],
	]),
	...pastSessions(second.exerciseId, 3_600_000, [
		[40, [10, 10, 10]],
		[42.5, [10, 10, 9]],
		[45, [10, 9, 9]],
		[45, [10, 10, 10]],
	]),
];
const me = (await (await page.request.get("/api/me")).json()) as { id: string };
const res = await page.request.post("/api/sync", {
	...write,
	data: { ops, userId: me.id },
});
if (!res.ok()) throw new Error(`seed failed: ${res.status()}`);
await page.reload();
await page.getByRole("button", { name: "Start workout" }).waitFor();
await shot(page, "03-today", true);

// 4. Logging: ghost values from the plan and last time.
await page.getByRole("button", { name: "Start workout" }).click();
await page.waitForURL(`${BASE}/workout`);
await page.getByRole("button", { name: "Complete set 1" }).first().waitFor();
await shot(page, "04-logging-ghosts");

// 5. One tap completes set 1 with the ghost values; the rest timer starts.
await page.getByRole("button", { name: "Complete set 1" }).first().click();
await page.getByRole("timer").waitFor();
await page.waitForTimeout(2200);
await shot(page, "05-rest-timer");

// 6. Warm-up and plates for the first exercise.
await page
	.getByRole("button", { name: /^Exercise options/ })
	.first()
	.click();
await page.getByRole("button", { name: "Warm-up & plates" }).click();
await page.getByText("Plates are per side").waitFor();
await shot(page, "06-warmup-plates");
await page.keyboard.press("Escape");
await page.waitForTimeout(500);

// 7. A heavier set 2 beats the record: in-session PR alert.
const weight2 = page.getByLabel("Set 2 weight, kg").first();
await weight2.fill("80");
await page.getByLabel("Set 2 reps").first().fill("8");
await page.getByRole("button", { name: "Complete set 2" }).first().click();
await page.getByText("New personal record").waitFor();
await shot(page, "07-pr-alert");

// 8. Finish, then history and the exercise chart.
await page.getByRole("button", { name: "Finish", exact: true }).click();
await page.getByRole("button", { name: "Finish and save" }).click();
await page.waitForURL(/\/history\//);
await page.getByText("Delete workout").waitFor();
await shot(page, "08-session-summary");
await page.goto("/history");
await page.getByText("Training").first().waitFor();
await shot(page, "09-history");
await page.goto(`/exercises/${encodeURIComponent(first.exerciseId)}`);
await page.getByText("Estimated 1RM").first().waitFor();
const chart = page.locator("svg[role=img]").first();
const box = await chart.boundingBox();
if (box)
	await page.touchscreen.tap(box.x + box.width * 0.7, box.y + box.height * 0.5);
await shot(page, "10-exercise-chart", true);
await page.goto("/programme");
await page.getByText("Working sets per week").waitFor();
await shot(page, "11-programme", true);
await page.goto("/settings");
await shot(page, "12-settings", true);

await browser.close();
