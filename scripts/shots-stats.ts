// Screenshots of the statistics, the exercise charts and the comparison on a workout at iPhone
// size, with made-up training: "start" (the first weeks of a programme), "year" (a year of it)
// and "health" (the Health & energy goal, running hidden). Run via scripts/shots.sh with
// SHOTS_SCRIPT=scripts/shots-stats.ts; CASES="start year" limits the run. The workouts go
// straight into the throwaway database (SHOTS_DB) through the test helper.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { defaultHealthProfile } from "../src/engine/health/profile.ts";
import { defaultLiftWeekdays } from "../src/engine/lift-week.ts";
import { dayOf, isoOf, weekday, weekOf } from "../src/engine/run/days.ts";
import { en } from "../src/i18n/en.ts";
import { sv } from "../src/i18n/sv.ts";
import type { Bootstrap, StatsDto } from "../src/lib/api-types.ts";
import type { TestWorkout } from "../src/test/workouts.ts";
import { signIn } from "./shots-login.ts";

const BASE = process.env.BASE ?? "http://127.0.0.1:3297";
const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
const CASES = (process.env.CASES ?? "start year health").split(" ");
if (!process.env.SHOTS_DB)
	throw new Error("SHOTS_DB is not set (run via scripts/shots.sh)");
process.env.DATABASE_URL = process.env.SHOTS_DB;
const { db } = await import("../src/db/index.ts");
const { activities, sessions, users } = await import(
	"../src/db/schema/index.ts"
);
const { runAs } = await import("../src/server/context.ts");
const { addWorkouts } = await import("../src/test/workouts.ts");
mkdirSync(OUT, { recursive: true });
const TZ = "Europe/Stockholm";
const DAY = 86_400_000;

const row = db.select().from(users).limit(1).get();
if (!row) throw new Error("no account in the throwaway database");
const user = {
	id: row.id,
	username: row.username,
	displayName: row.displayName,
	role: "owner" as const,
	locale: "en" as const,
	sessionId: null,
};
const add = (list: TestWorkout[]) => runAs(user, () => addWorkouts(list));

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
	serviceWorkers: "block",
});
await context.addInitScript(
	(theme) => localStorage.setItem("stal-theme", theme),
	THEME,
);
const page = await context.newPage();
const failures: string[] = [];
page.on("pageerror", (e) => failures.push(e.message));
page.on("console", (m) => m.type() === "error" && failures.push(m.text()));
const write = { headers: { origin: new URL(BASE).origin } };
async function send(method: "PUT" | "POST", url: string, data: unknown) {
	const r = await page.request.fetch(url, { ...write, method, data });
	if (!r.ok()) throw new Error(`${url}: ${r.status()} ${await r.text()}`);
	return r.json();
}
const get = async <T>(url: string) =>
	(await (await page.request.get(url)).json()) as T;

let lang = "en";
async function language(locale: "en" | "sv") {
	lang = locale;
	await send("PUT", "/api/me", { locale });
}
async function shot(name: string, fullPage = true, p: Page = page) {
	await p.waitForTimeout(600);
	const wide = await p.evaluate(
		() => document.documentElement.scrollWidth > window.innerWidth,
	);
	if (wide) failures.push(`${name}: wider than the screen`);
	const save = async (suffix = "") => {
		const file = join(OUT, `${name}${suffix}-${lang}-${THEME}.png`);
		await p.screenshot({ path: file });
		console.log(file);
	};
	if (!fullPage) return save();
	// Long pages in parts, as on a tall phone: one capture that long repeats itself.
	const height = 1800;
	await p.setViewportSize({ width: 390, height });
	const total = await p.evaluate(() => document.documentElement.scrollHeight);
	for (let i = 0; i * height < total; i++) {
		await p.evaluate((y) => window.scrollTo(0, y), i * height);
		await p.waitForTimeout(250);
		await save(`-${i + 1}`);
	}
	await p.setViewportSize({ width: 390, height: 844 });
}
const m = () => (lang === "sv" ? sv : en);
async function openStats(period: string) {
	await page.goto(`/history/stats?period=${period}`);
	await page
		.getByRole("heading", { name: m().stats.consistency.title })
		.waitFor({ timeout: 120_000 });
}

const today = dayOf(
	new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(Date.now()),
);
const monday = weekOf(today);
/** Wobble that is the same every run. */
const wobble = (n: number) => ((n * 7919) % 11) / 10 - 0.5;
const plates = (kg: number) => Math.max(2.5, Math.round(kg / 2.5) * 2.5);

await signIn(page);
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
let boot = {} as Bootstrap;

/** A programme session done on a day, at `scale` of its loads. */
function workout(
	plan: { name: string; id?: string; exercises: PlannedExercise[] },
	day: number,
	scale: number,
): TestWorkout {
	const timed = new Set(boot.exercises.filter((e) => e.timed).map((e) => e.id));
	const at = day * DAY + 16.5 * 3_600_000;
	return {
		at,
		minutes: 42 + (day % 5) * 4,
		title: plan.name,
		tz: TZ,
		routineId: plan.id ?? null,
		exercises: plan.exercises.map((e, k) => ({
			id: e.exerciseId,
			sets: [
				...(k === 0 ? [{ kg: 20, reps: 8, type: "warmup" as const }] : []),
				...Array.from({ length: e.sets }, (_, i) =>
					timed.has(e.exerciseId)
						? { seconds: 40 + ((day + i) % 4) * 5 }
						: {
								kg: plates((e.targetLoadKg ?? 24 + k * 6) * scale),
								reps: Math.max(
									1,
									e.repMin + Math.round(wobble(day + i) * 2 + 0.6),
								),
								rir: 2,
							},
				),
			],
		})),
	};
}
type PlannedExercise = Pick<
	Bootstrap["routines"][number]["exercises"][number],
	"exerciseId" | "sets" | "repMin" | "targetLoadKg"
>;

/** Four days a week from `weeks` weeks ago, begun with a ramp-in; one session was missed. */
async function programme(weeks: number, rampWeeks: 2 | 3) {
	const start = monday - weeks * 7;
	await send("POST", "/api/programme", {
		daysPerWeek: 4,
		rampWeeks,
		monthsOff: 6,
		startDate: isoOf(start),
		baselines: {},
	});
	boot = await get<Bootstrap>("/api/bootstrap");
	const planned = [...(boot.programme?.sessions ?? [])].sort(
		(a, b) => a.week - b.week || a.day - b.day,
	);
	const done = Array.from({ length: weeks + 1 }, (_, w) =>
		defaultLiftWeekdays(4).map((wd) => start + w * 7 + wd),
	)
		.flat()
		.filter((d) => d < today && d !== start + defaultLiftWeekdays(4)[1])
		.map((d, i) => workout(planned[i], d, 0.9 + i * 0.012));
	add(done);
	return { planned, done };
}

if (CASES.includes("start")) {
	const { done: first } = await programme(3, 3);
	await openStats("3m");
	await shot("start-stats");
	await language("sv");
	await openStats("4w");
	await shot("start-stats-4w");
	await language("en");
	await page.goto(`/exercises/${encodeURIComponent(BENCH)}`);
	await page.getByText(en.stats.exercise.recent).waitFor();
	await shot("start-exercise");
	// The exercise done most without a single set that gives an estimated 1RM.
	const byExercise = new Map<string, TestWorkout["exercises"][]>();
	for (const w of first)
		for (const e of w.exercises ?? [])
			if (e.sets.every((x) => x.kg && x.type !== "warmup"))
				byExercise.set(e.id, [...(byExercise.get(e.id) ?? []), [e]]);
	const highRep = [...byExercise]
		.filter(([, list]) =>
			list.flat().every((e) => e?.sets.every((x) => (x.reps ?? 0) > 10)),
		)
		.sort((a, b) => b[1].length - a[1].length)[0]?.[0];
	if (!highRep) throw new Error("no exercise with only high-rep sets");
	await page.goto(`/exercises/${encodeURIComponent(highRep)}`);
	await page.getByText(en.stats.exercise.recent).waitFor();
	await shot("start-exercise-highrep");
	await page
		.getByRole("radio", { name: en.stats.exercise.metrics.reps })
		.click();
	await shot("start-exercise-highrep-reps", false);
	await page
		.getByRole("radio", { name: en.stats.exercise.metrics.e1rm })
		.click();
	await shot("start-exercise-highrep-1rm", false);
	await page.goto("/history");
	await page.locator('a[href^="/history/"] h2').first().waitFor();
	await shot("start-history", false);
	await page.locator('a[href^="/history/"] h2').first().click();
	await page.getByText(en.stats.compare.title).waitFor();
	await shot("start-workout");
}

if (CASES.includes("year")) {
	// Six weeks into a programme, with a year of four a week before it: a few weeks off, and
	// slowly heavier.
	db.delete(sessions).where(eq(sessions.userId, user.id)).run();
	const { planned } = await programme(6, 2);
	const build = planned.filter((s) => s.week === planned[0].week + 4);
	const list: TestWorkout[] = [];
	for (let w = 53; w > 6; w--) {
		if ([20, 21, 38].includes(w)) continue;
		defaultLiftWeekdays(4).forEach((wd, i) => {
			if ((w * 4 + i) % 9 === 4) return;
			list.push(
				workout(
					{ name: build[i].name, exercises: build[i].exercises },
					monday - w * 7 + wd,
					0.7 + (53 - w) * 0.0035 + wobble(w) * 0.02,
				),
			);
		});
	}
	add(list);
	await openStats("1y");
	await shot("year-stats");
	await openStats("3m");
	await page
		.getByRole("button", { name: new RegExp(`^${en.group.back}`) })
		.click();
	await shot("year-stats-3m");
	await language("sv");
	await openStats("1y");
	await shot("year-stats");
	await page.goto(`/exercises/${encodeURIComponent(BENCH)}`);
	await page.getByRole("radio", { name: sv.stats.periods["1y"] }).click();
	await shot("year-exercise");
	await language("en");
	await page.goto(`/exercises/${encodeURIComponent(BENCH)}`);
	await page.getByRole("radio", { name: en.stats.periods.all }).click();
	await page
		.getByRole("radio", { name: en.stats.exercise.metrics.topKg })
		.click();
	// A tap on the line shows that workout.
	const chart = page.getByRole("slider").first();
	const box = await chart.boundingBox();
	if (box) await chart.tap({ position: { x: box.width * 0.6, y: 60 } });
	await shot("year-exercise-heaviest", false);
}

if (CASES.includes("health")) {
	db.delete(sessions).where(eq(sessions.userId, user.id)).run();
	const p = defaultHealthProfile(0);
	const { onboardedAt: _o, screen, ...profile } = p;
	const { at: _at, ...answers } = screen;
	await send("PUT", "/api/goal", {
		goal: "health",
		health: { ...profile, tz: TZ, screen: answers },
	});
	await send("PUT", "/api/settings/ui", { running: false });
	const stats = () => get<StatsDto>("/api/stats?period=3m");
	if ((await stats()).firstDay != null) failures.push("health: not empty");
	await page.goto("/history/stats");
	await page.getByText(en.stats.emptyTitle).waitFor({ timeout: 120_000 });
	await shot("health-empty", false);
	const moves: [string, number, number | null][] = [
		["Dumbbell_Bench_Press", 10, 8],
		["Goblet_Squat", 10, 12],
		["Seated_Cable_Rows", 12, 25],
	];
	const list: TestWorkout[] = [];
	for (let d = monday - 6 * 7; d < today; d++) {
		const wd = weekday(d);
		const week = isoOf(weekOf(d));
		if (wd === 1 || wd === 4)
			list.push({
				at: d * DAY + 8 * 3_600_000,
				minutes: 24 + (d % 4) * 2,
				title: wd === 1 ? "Whole body A" : "Whole body B",
				tz: TZ,
				planItem: `${week}:S${wd === 1 ? 1 : 2}`,
				exercises: moves.map(([id, reps, kg]) => ({
					id,
					sets: [0, 1].map(() => ({ reps, kg })),
				})),
			});
		if (wd === 0 || wd === 2 || wd === 5)
			db.insert(activities)
				.values({
					id: crypto.randomUUID(),
					userId: user.id,
					startedAt: d * DAY + 15 * 3_600_000,
					date: isoOf(d),
					kind: wd === 5 ? "swimming" : "brisk_walk",
					minutes: wd === 5 ? 30 : 25,
					intensity: "moderate",
					createdAt: d * DAY,
				})
				.run();
	}
	add(list);
	await openStats("3m");
	await shot("health-stats");
	await language("sv");
	await openStats("4w");
	await shot("health-stats-4w");
	await language("en");
	await page.goto("/exercises/Goblet_Squat");
	await page.getByText(en.stats.exercise.recent).waitFor();
	await shot("health-exercise", false);
	await page.goto("/history");
	await page.locator('a[href^="/history/"] h2').first().click();
	await page.getByText(en.history.edit).waitFor();
	await shot("health-workout", false);
}

await browser.close();
if (failures.length) {
	console.error([...new Set(failures)].join("\n"));
	process.exit(1);
}
