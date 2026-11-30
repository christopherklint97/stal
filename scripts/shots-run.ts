// Screenshots of the running screens at iPhone size. Run via
//   GARMIN_API_KEY=shots-fake-key GARMIN_API_BASE_URL=http://127.0.0.1:3298 \
//   SHOTS_SCRIPT=scripts/shots-run.ts COACH_FIXTURES=1 ./scripts/shots.sh <out-dir>
// A fake Garmin Personal API on 127.0.0.1:3298 serves one synthetic activity and two weeks of
// synthetic health values (shapes from the official spec), so the Garmin screens show data.
// Every run is synthetic: FIT files from encodeActivity, no personal data.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { encodeActivity } from "../src/server/run/fit.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
const FAKE_PORT = Number(process.env.GARMIN_FAKE_PORT ?? 3298);
mkdirSync(OUT, { recursive: true });

const TZ = "Europe/Stockholm";

/** Toasts sit over the top of the page; hide them for this page's shot (a reload resets it). */
async function toastsGone(page: Page) {
	await page.addStyleTag({ content: "[data-sonner-toaster]{display:none}" });
}

async function shot(page: Page, name: string) {
	await page.waitForTimeout(600);
	const file = join(OUT, `${name}-${THEME}.png`);
	await page.screenshot({ path: file });
	console.log(file);
}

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

/** Local midnight `days` from today in Stockholm, plus `hour`. */
function localAt(days: number, hour: number): Date {
	const now = new Date();
	const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
	const [y, m, d] = ymd.split("-").map(Number);
	// Stockholm is UTC+1 in winter, UTC+2 in summer; the hour only needs to land on the day.
	return new Date(Date.UTC(y, m - 1, d + days, hour - 1));
}
const iso = (d: Date) => d.toISOString().slice(0, 10);
const mondayOffset = () => {
	const wd = (localAt(0, 12).getUTCDay() + 6) % 7;
	return -wd;
};

// --- fake Garmin Personal API ------------------------------------------------------------

const garminRun = encodeActivity({
	start: localAt(-1, 7),
	minutes: 37,
	speed: 2.05,
	hr: 136,
	cadence: 162,
	utcOffsetMin: 60,
});
const fake = Bun.serve({
	port: FAKE_PORT,
	hostname: "127.0.0.1",
	fetch(req) {
		const u = new URL(req.url);
		const p = u.pathname;
		if (p.endsWith("/personal-api-key/token")) {
			const exp = Math.floor(Date.now() / 1000) + 86_400;
			return new Response(
				`h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`,
			);
		}
		if (p.endsWith("/activities/search/activities"))
			return Response.json(
				u.searchParams.get("start") === "0"
					? [
							{
								activityId: 9001,
								activityName: "Walk-run",
								activityType: { typeKey: "running" },
								beginTimestamp: localAt(-1, 7).getTime(),
								distance: 37 * 60 * 2.05,
								duration: 37 * 60,
							},
						]
					: [],
			);
		if (p.endsWith("/download-service/files/activity/9001"))
			return new Response(new Blob([new Uint8Array(garminRun)]));
		const days = Array.from({ length: 14 }, (_, i) =>
			iso(localAt(-13 + i, 12)),
		);
		const wave = (i: number, a: number) => Math.round(Math.sin(i / 2) * a);
		if (p.includes("/usersummary-service/"))
			return Response.json({
				data: days.map((calendarDate, i) => ({
					calendarDate,
					heartRate: { restingValue: 54 + wave(i, 2) },
					bodyBattery: {
						highestValue: 80 + wave(i, 8),
						lowestValue: 22 + wave(i, 5),
					},
				})),
			});
		if (p.includes("/hrv-service/"))
			return Response.json({
				hrvSummaries: days.map((calendarDate, i) => ({
					calendarDate,
					lastNightAvg: 58 + wave(i, 5),
				})),
			});
		if (p.includes("/sleep-service/"))
			return Response.json(
				days.map((calendarDate, i) => ({
					calendarDate,
					deepSleepSeconds: 5400 + wave(i, 600),
					lightSleepSeconds: 14_400,
					remSleepSeconds: 6000,
					sleepScores: { overall: { value: 78 + wave(i, 6) } },
				})),
			);
		if (p.includes("/maxmet/"))
			return Response.json([
				{ generic: { calendarDate: days.at(-1), vo2MaxValue: 44 } },
			]);
		return new Response(null, { status: 404 });
	},
});

// --- browser -----------------------------------------------------------------------------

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
	acceptDownloads: true,
});
await context.addInitScript(
	(theme) => localStorage.setItem("stal-theme", theme),
	THEME,
);
const page = await context.newPage();
page.on("dialog", (d) => void d.accept());
await signIn(page);
const write = { headers: { origin: new URL(BASE).origin } };
const post = async (url: string, data: unknown) => {
	const r = await page.request.post(url, { ...write, data });
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
	return r.json();
};

await page.goto("/");
await page.getByText("No programme yet").waitFor({ timeout: 120_000 });

// A 4-day lifting programme, so the calendar has heavy leg days.
await page.goto("/programme/new");
await page.getByRole("radio", { name: "4" }).click();
await page.getByLabel("Squat kg").fill("100");
await page.getByLabel("Squat Reps").fill("5");
await page.getByLabel("Squat RPE").fill("8");
await page.getByLabel("Bench press kg").fill("80");
await page.getByLabel("Bench press Reps").fill("5");
await page.getByRole("button", { name: "Create programme" }).click();
await page.waitForURL(`${BASE}/`);

// Goal setup (the form; the plan itself starts three weeks back through the API).
await page.goto("/run/setup");
await page.getByRole("button", { name: /^5K/ }).click();
await shot(page, "p3-01-goal-setup");
for (const label of [
	"Walked 30 minutes",
	"10 single-leg squats",
	"20 single-leg calf raises",
	"10 single-leg hops",
])
	await page.getByLabel(new RegExp(label)).check();
await shotAt(page, "p3-02-readiness", "h2:text-is('Before the first run')");

const start = mondayOffset() - 21;
await post("/api/running/plan", {
	goal: "5k",
	startDate: iso(localAt(start, 12)),
	startStep: 2,
	painBaseline: 1,
	ready: true,
});

// Eight walk-run sessions over three weeks, each with green check-ins.
const sessions = [1, 3, 5, 8, 10, 12, 15, 17].map((d, i) => ({
	day: start + d,
	minutes: 30 + Math.floor(i / 2) * 2,
}));
const form = new FormData();
for (const [i, s] of sessions.entries())
	form.append(
		"file",
		new File(
			[
				new Uint8Array(
					encodeActivity({
						start: localAt(s.day, 7),
						minutes: s.minutes,
						speed: 1.9 + i * 0.02,
						hr: 132 + (i % 3),
						cadence: 158 + i,
						utcOffsetMin: 60,
					}),
				),
			],
			`run-${i + 1}.fit`,
		),
	);
form.append("tz", TZ);
const up = await page.request.post("/api/runs/upload", {
	...write,
	multipart: form,
});
const results = (await up.json()) as { runId: string | null }[];
for (const r of results) {
	if (!r.runId) throw new Error("seed upload failed");
	await post(`/api/runs/${r.runId}/checkin`, {
		kind: "after_run",
		score: 1,
	});
	await post(`/api/runs/${r.runId}/checkin`, {
		kind: "next_morning",
		score: 1,
	});
}
// Yesterday's run arrives from Garmin, without check-ins yet.
const synced = (await post("/api/garmin/sync", {})) as {
	status: { lastError: string | null; activities: number };
};
if (synced.status.lastError || synced.status.activities < 1)
	throw new Error(`garmin sync: ${JSON.stringify(synced.status)}`);

// Today: lifting first, then the run side with the check-in prompts.
await page.goto("/");
await page.getByText("How did Walk-run feel?").waitFor();
await shotAt(page, "p3-03-today-checkin-due", "text=How did Walk-run feel?");
await page.getByText("How did Walk-run feel?").click();
const sheet = page.getByRole("dialog");
await sheet.getByRole("button", { name: "Pain 2", exact: true }).click();
await sheet.getByRole("button", { name: "Knee" }).click();
await shot(page, "p3-04-post-run-checkin");
await sheet.getByRole("button", { name: "Save check" }).click();
await sheet.waitFor({ state: "hidden" });
await page.getByText("Morning check after Walk-run").click();
await page
	.getByRole("dialog")
	.getByRole("button", { name: "Pain 1", exact: true })
	.click();
await page
	.getByRole("dialog")
	.getByRole("button", { name: "Save check" })
	.click();
await page.getByRole("dialog").waitFor({ state: "hidden" });

// Run tab.
await page.goto("/run");
await page.getByText("Levels").waitFor();
await shot(page, "p3-05-run-tab");
await shotAt(page, "p3-06-run-intervals", "text=/^(Today's run|Next run)$/");
await shotAt(page, "p3-07-levels-timeline", "#levels-h");
await shotAt(page, "p3-08-load-strength", "#load-h");
await shotAt(page, "p3-09-history", "#runs-h");

// Watch download sheet.
await page.getByRole("button", { name: "Download for watch" }).first().click();
await page.getByText("Send to your watch").waitFor();
await shot(page, "p3-10-watch-sheet");
const [download] = await Promise.all([
	page.waitForEvent("download"),
	page.getByRole("link", { name: "Download workout (.fit)" }).click(),
]);
if (!download.suggestedFilename().endsWith(".fit"))
	throw new Error("workout download failed");
await page.keyboard.press("Escape");

// Week calendar and the move sheet with a clash.
await page.goto("/run/week");
await page.getByText("heavy legs").first().waitFor();
await shot(page, "p3-11-week-calendar");
const movable = page.locator("button:has-text('Walk-run')");
if ((await movable.count()) > 0) {
	await movable.first().click();
	const m = page.getByRole("dialog");
	const clash = m.locator(
		"button:has-text('Clash'), button:has-text('Heads-up')",
	);
	if ((await clash.count()) > 0) await clash.first().click();
	await shot(page, "p3-12-move-run");
	await page.keyboard.press("Escape");
}

// Run detail with charts (the Garmin run).
await page.goto("/run");
await page.getByText("Levels").waitFor();
await page.locator("a[href^='/run/']:has-text('Walk-run')").first().click();
await page.getByRole("heading", { name: "Pace (min/km)" }).waitFor();
await shot(page, "p3-13-run-detail");
await shotAt(page, "p3-14-run-charts", "h2:text-is('Pace (min/km)')");

// FIT upload: one new file and one already here.
await page.goto("/run");
await page.getByText("Levels").waitFor();
await page.getByRole("button", { name: "Upload FIT" }).click();
await page.getByLabel("Choose files").setInputFiles([
	{
		name: "evening-run.fit",
		mimeType: "application/octet-stream",
		buffer: Buffer.from(
			encodeActivity({
				start: localAt(start + 19, 18),
				minutes: 20,
				speed: 2.3,
				utcOffsetMin: 60,
			}),
		),
	},
	{
		name: "run-8.fit",
		mimeType: "application/octet-stream",
		buffer: Buffer.from(
			encodeActivity({
				start: localAt(sessions[7].day, 7),
				minutes: sessions[7].minutes,
				speed: 1.9 + 7 * 0.02,
				hr: 133,
				cadence: 165,
				utcOffsetMin: 60,
			}),
		),
	},
]);
await page.getByText("Already here").waitFor();
await shot(page, "p3-15-fit-upload");
await page.keyboard.press("Escape");
await page.getByRole("button", { name: "Log by hand" }).click();
await page.getByRole("heading", { name: "Log a run" }).waitFor();
await toastsGone(page);
await shot(page, "p3-16-manual-run");
await page.keyboard.press("Escape");

// Garmin settings after a sync.
await page.goto("/settings");
await page.getByRole("button", { name: "Sync Garmin now" }).click();
await page.getByText("Synced").waitFor();
await toastsGone(page);
await shotAt(page, "p3-17-garmin-settings", "#garmin");

// Coach: a running question goes through the run-plan tool.
await page.goto("/coach");
await page.getByLabel("Ask the coach…").fill("How is my running going?");
await page.getByRole("button", { name: "Send" }).click();
await page.getByText(/walk-run step/).waitFor();
await shot(page, "p3-18-coach-running");

await page.goto("/coach/review");
await page.getByRole("button", { name: /Write/ }).click();
await page.getByText("Next week").waitFor();
await shot(page, "p3-19-weekly-review");

// Amber: the latest run's check gets worse.
const running = (await (await page.request.get("/api/running")).json()) as {
	recent: { id: string; source: string }[];
};
const latest = running.recent[0].id;
await post(`/api/runs/${latest}/checkin`, {
	kind: "after_run",
	score: 4,
	area: "knee",
});
await page.goto("/run");
await page.getByText("Amber: hold").waitFor();
await shot(page, "p3-20-amber");

// Red twice in four weeks: running pauses and the physio prompt shows.
await post(`/api/runs/${running.recent[3].id}/checkin`, {
	kind: "after_run",
	score: 7,
	area: "knee",
});
await post(`/api/runs/${latest}/checkin`, {
	kind: "after_run",
	score: 7,
	area: "knee",
	swelling: true,
});
await page.goto("/run");
await page.getByText("Running paused").waitFor();
await shot(page, "p3-21-red-physio");
await page.goto("/");
await page.getByText("Running paused").waitFor();
await shotAt(page, "p3-22-today-red", "text=Running paused");

await browser.close();
fake.stop(true);
