// Show/hide switches, gym defaults for health users, the walk-run path in the week queue and
// the health reminders.
import { beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { db } from "#/db/index.ts";
import { painFlags } from "#/db/schema/index.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "#/engine/health/profile.ts";
import { runItemId } from "#/engine/health/week.ts";
import { FIRST_RUN_ALLOWANCE } from "#/engine/run/caps.ts";
import { isoOf, localDay, weekOf } from "#/engine/run/days.ts";
import {
	DEFAULT_SETTINGS,
	DEFAULT_UI,
	type GymSettings,
	HEALTH_GYM_DEFAULTS,
	type UiPrefs,
} from "#/engine/settings.ts";
import type { Bootstrap, HealthDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { healthToday, saveDailyCheckin, saveGoal } from "./health.ts";
import { dismissReminder, pushReminders } from "./reminders.ts";
import { runningState } from "./run/plan.ts";

beforeAll(() => ensureExercises(db));

const MON = Date.parse("2026-11-30T08:00:00Z");

function answers(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(MON);
	const { onboardedAt: _o, ...rest } = {
		...p,
		days: [0, 2, 4, 5] as HealthProfile["days"],
		minutes: 45 as const,
		tz: "Europe/Stockholm",
		...over,
	};
	const { at: _a, ...screen } = rest.screen;
	return { ...rest, screen };
}

const call = async <T = unknown>(
	user: RequestUser,
	method: string,
	path: string,
	data?: unknown,
) => {
	const res = await handleApi(
		new Request(`http://127.0.0.1:3290${path}`, {
			method,
			headers: headersFor(user),
			body: data === undefined ? undefined : JSON.stringify(data),
		}),
	);
	return {
		status: res.status,
		data: (await res.json().catch(() => null)) as T,
	};
};

describe("show running and gym settings", () => {
	test("both are on by default, for strength and health users alike", async () => {
		const strength = createTestUser();
		const health = createTestUser();
		asUser(health, () => saveGoal({ goal: "health", health: answers() }, MON));
		for (const u of [strength, health]) {
			const boot = await call<Bootstrap>(u, "GET", "/api/bootstrap");
			expect(boot.data.ui).toEqual(DEFAULT_UI);
			expect(DEFAULT_UI).toEqual({ running: true, gym: true });
		}
	});

	test("a switch is per user and only changes itself", async () => {
		const u = createTestUser();
		const other = createTestUser();
		await call(u, "PUT", "/api/settings", { ...DEFAULT_SETTINGS, barKg: 15 });
		const off = await call<UiPrefs>(u, "PUT", "/api/settings/ui", {
			running: false,
		});
		expect(off.data).toEqual({ running: false, gym: true });
		const gymOff = await call<UiPrefs>(u, "PUT", "/api/settings/ui", {
			gym: false,
		});
		expect(gymOff.data).toEqual({ running: false, gym: false });
		const boot = await call<Bootstrap>(u, "GET", "/api/bootstrap");
		expect(boot.data.ui).toEqual({ running: false, gym: false });
		// Hiding is not deleting: the gym settings are untouched.
		expect(boot.data.settings.barKg).toBe(15);
		const theirs = await call<Bootstrap>(other, "GET", "/api/bootstrap");
		expect(theirs.data.ui).toEqual(DEFAULT_UI);
		const bad = await call(u, "PUT", "/api/settings/ui", { running: "no" });
		expect(bad.status).toBe(400);
	});

	test("hiding running keeps the run plan and its runs", async () => {
		const u = createTestUser();
		const plan = await call(u, "POST", "/api/running/plan", {
			goal: "5k",
			startDate: "2026-11-30",
			ready: true,
		});
		expect(plan.status).toBe(200);
		await call(u, "PUT", "/api/settings/ui", { running: false });
		const running = await call<{ plan: unknown }>(u, "GET", "/api/running");
		expect(running.data.plan).not.toBeNull();
	});
});

describe("gym settings for a health user", () => {
	test("gentler defaults until she saves her own", async () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		const boot = await call<Bootstrap>(u, "GET", "/api/bootstrap");
		expect(boot.data.settings).toEqual(HEALTH_GYM_DEFAULTS);
		expect(boot.data.settings.warmups).toBe(false);
		expect(boot.data.settings.rest.main).toBeLessThan(
			DEFAULT_SETTINGS.rest.main,
		);
		const saved = await call<GymSettings>(u, "PUT", "/api/settings", {
			...HEALTH_GYM_DEFAULTS,
			rest: { main: 120, secondary: 90, accessory: 60 },
			warmups: true,
		});
		expect(saved.data.rest.main).toBe(120);
		expect(saved.data.warmups).toBe(true);
		const again = await call<Bootstrap>(u, "GET", "/api/bootstrap");
		expect(again.data.settings.rest.main).toBe(120);
	});

	test("strength users keep the gym defaults", async () => {
		const u = createTestUser();
		const boot = await call<Bootstrap>(u, "GET", "/api/bootstrap");
		expect(boot.data.settings).toEqual(DEFAULT_SETTINGS);
	});
});

describe("the walk-run path in her week", () => {
	const TZ = "Europe/Stockholm";
	const ALL = [0, 1, 2, 3, 4, 5, 6] as HealthProfile["days"];
	// Monday of the real current week: the run plan and the week replan read the clock, so the
	// test stays in this week but always starts from its first day.
	const MONDAY = Date.parse(
		`${isoOf(weekOf(localDay(Date.now(), TZ)))}T07:00:00Z`,
	);
	const now = () => MONDAY;
	const todayIso = () => isoOf(localDay(MONDAY, TZ));
	const aerobic = (h: HealthDto) =>
		h.queue
			.filter((q) => q.kind === "aerobic" && !q.dropped)
			.reduce((n, q) => n + q.minutes, 0);

	async function onPath() {
		const u = createTestUser();
		asUser(u, () =>
			saveGoal(
				{ goal: "health", health: answers({ runPath: true, days: ALL }) },
				now(),
			),
		);
		return u;
	}

	async function startPlan(u: RequestUser) {
		const res = await call(u, "POST", "/api/running/plan", {
			goal: "5k",
			startDate: todayIso(),
			ready: true,
		});
		expect(res.status).toBe(200);
	}

	test("before the run plan starts: a setup prompt and walks only", async () => {
		const u = await onPath();
		const h = asUser(u, () => healthToday(now())) as HealthDto;
		expect(h.runPath).toBe("setup");
		expect(h.reasons).toContain("RUN_PATH_AFTER_WALKING");
		expect(h.queue.some((q) => q.run)).toBe(false);
	});

	test("runs come from the run plan, with its caps and days, in place of walks", async () => {
		const u = await onPath();
		const before = asUser(u, () => healthToday(now())) as HealthDto;
		await startPlan(u);
		const h = asUser(u, () => healthToday(now())) as HealthDto;
		const running = asUser(u, () => runningState(now()));
		expect(h.runPath).toBe("active");
		expect(h.reasons).toContain("RUN_PATH_RUNS");
		const runs = h.queue.filter((q) => q.kind === "run");
		expect(runs.length).toBeGreaterThan(0);
		// Same sessions and minutes as the run plan's week (placed and unplaced).
		const plan = [
			...(running.week?.runs ?? []),
			...(running.week?.dropped ?? []),
		];
		for (const r of runs) {
			const p = plan.find((x) => x.key === r.run?.key);
			expect(p?.minutes).toBe(r.minutes);
			// No run in the last 30 days: the first-session cap holds.
			expect(r.minutes).toBeLessThanOrEqual(FIRST_RUN_ALLOWANCE.minutes);
		}
		// Never on consecutive days.
		const days = runs
			.filter((r) => !r.dropped)
			.map((r) => r.day)
			.sort();
		for (let i = 1; i < days.length; i++)
			expect((days[i] as number) - (days[i - 1] as number)).toBeGreaterThan(1);
		// Lift before run on a shared day.
		for (const r of runs) {
			const s = h.queue.findIndex(
				(q) => q.kind === "strength" && q.day === r.day,
			);
			if (s >= 0) expect(s).toBeLessThan(h.queue.indexOf(r));
		}
		expect(aerobic(h)).toBeLessThan(aerobic(before));
	});

	test("a run logged from her queue counts, and its pain check-in follows", async () => {
		const u = await onPath();
		await startPlan(u);
		const h = asUser(u, () => healthToday(now())) as HealthDto;
		const first = h.queue.find((q) => q.id === "R1");
		expect(first?.kind).toBe("run");
		const logged = await call<{ id: string }>(u, "POST", "/api/runs", {
			date: `${todayIso()}T09:00`,
			tz: TZ,
			durationMin: 20,
			plannedKey: first?.run?.key,
		});
		expect(logged.status).toBe(200);
		const after = asUser(u, () => healthToday(now())) as HealthDto;
		const done = after.queue.find((q) => q.id === "R1");
		expect(done?.done).toBe(true);
		expect(done?.run?.runId).toBe(logged.data.id);
		expect(after.progress.movementMin).toBeGreaterThanOrEqual(20);
		const due = asUser(u, () => runningState(now()));
		expect(
			due.checkinsDue.some(
				(c) => c.runId === logged.data.id && c.kind === "after_run",
			),
		).toBe(true);
		const check = await call(u, "POST", `/api/runs/${logged.data.id}/checkin`, {
			kind: "after_run",
			score: 1,
		});
		expect(check.status).toBe(200);
		const later = asUser(u, () => runningState(now()));
		expect(
			later.checkinsDue.some(
				(c) => c.runId === logged.data.id && c.kind === "after_run",
			),
		).toBe(false);
	});

	test("light mode holds the runs: they become walks of the same minutes", async () => {
		const u = await onPath();
		await startPlan(u);
		const active = asUser(u, () => healthToday(now())) as HealthDto;
		const light = answers({
			runPath: true,
			days: ALL,
			screen: {
				...answers().screen,
				at: now(),
				answers: {
					heart: false,
					chest_pain: false,
					dizziness: false,
					chronic: true,
					medication: false,
					joint: false,
					supervised: false,
				},
				cleared: "no",
			},
		});
		const saved = asUser(u, () =>
			saveGoal({ goal: "health", health: light }, now()),
		);
		// Her choice is kept; the runs are held, not dropped from her plan.
		expect(saved.health?.runPath).toBe(true);
		const h = asUser(u, () => healthToday(now())) as HealthDto;
		expect(h.mode).toBe("light");
		expect(h.runPath).toBe("held");
		expect(h.reasons).toContain("RUN_PATH_HELD");
		const held = h.queue.filter((q) => q.run);
		expect(held.length).toBeGreaterThan(0);
		for (const q of held) {
			expect(q.kind).toBe("aerobic");
			expect(q.modality).toBe("brisk_walk");
			expect(q.run?.held).toBe(true);
			expect(q.run?.note).toBeTruthy();
		}
		expect(h.queue.some((q) => q.kind === "run")).toBe(false);
		// Each held walk keeps its run's day.
		expect(new Set(held.map((q) => q.day)).size).toBe(held.length);
		// The run plan itself shows them blocked with the reason.
		const running = asUser(u, () => runningState(now()));
		expect(
			running.week?.runs
				.filter((r) => r.status !== "done")
				.every(
					(r) =>
						r.status === "blocked" &&
						r.reasons.some((x) => x.code === "health_light"),
				),
		).toBe(true);
		// Same total: the held runs are walks now, not extra walks.
		expect(Math.abs(aerobic(h) - (aerobic(active) + sumRuns(active)))).toBe(0);
	});

	test("pregnancy holds the runs; a new opt-in in light mode isn't taken", async () => {
		const u = await onPath();
		await startPlan(u);
		const due = isoOf(localDay(Date.now(), TZ) + 120);
		asUser(u, () =>
			saveGoal(
				{
					goal: "health",
					health: answers({
						runPath: true,
						days: ALL,
						pregnancy: { status: "pregnant", since: null, due },
					}),
				},
				now(),
			),
		);
		const h = asUser(u, () => healthToday(now())) as HealthDto;
		expect(h.runPath).toBe("held");
		const running = asUser(u, () => runningState(now()));
		expect(
			running.week?.runs.some((r) =>
				r.reasons.some((x) => x.code === "health_pregnancy"),
			),
		).toBe(true);

		const fresh = createTestUser();
		const saved = asUser(fresh, () =>
			saveGoal(
				{
					goal: "health",
					health: answers({
						runPath: true,
						pregnancy: { status: "pregnant", since: null, due },
					}),
				},
				now(),
			),
		);
		expect(saved.health?.runPath).toBe(false);
	});

	const lightAnswers = () =>
		answers({
			runPath: true,
			days: ALL,
			screen: {
				...answers().screen,
				at: now(),
				answers: {
					heart: false,
					chest_pain: false,
					dizziness: false,
					chronic: true,
					medication: false,
					joint: false,
					supervised: false,
				},
				cleared: "no",
			},
		});

	test("a held run with a pain flag is dropped, not turned into a walk", async () => {
		const u = await onPath();
		await startPlan(u);
		asUser(u, () =>
			saveGoal({ goal: "health", health: lightAnswers() }, now()),
		);
		db.insert(painFlags)
			.values({
				id: crypto.randomUUID(),
				userId: u.id,
				region: "knee",
				level: "red",
				rule: "test",
				expiresAt: now() + 14 * 86_400_000,
			})
			.run();
		const h = asUser(u, () => healthToday(now())) as HealthDto;
		const runs = h.queue.filter((q) => q.run);
		expect(runs.length).toBeGreaterThan(0);
		for (const q of runs) {
			expect(q.dropped).toBe(true);
			expect(q.run?.held).toBe(false);
			expect(q.modality).not.toBe("brisk_walk");
		}
		expect(h.nextUp == null || !runs.some((q) => q.id === h.nextUp)).toBe(true);
	});

	test("hiding running pauses the path in her week, and turning it on brings it back", async () => {
		// The switch refits the week at the real clock: pin it to this test's Monday.
		setSystemTime(new Date(now()));
		const u = await onPath();
		const walksOnly = asUser(u, () => healthToday(now())) as HealthDto;
		await startPlan(u);
		const on = asUser(u, () => healthToday(now())) as HealthDto;
		expect(on.queue.some((q) => q.kind === "run")).toBe(true);

		await call(u, "PUT", "/api/settings/ui", { running: false });
		const off = asUser(u, () => healthToday(now())) as HealthDto;
		expect(off.runPath).toBe("off");
		expect(off.queue.some((q) => q.run || q.kind === "run")).toBe(false);
		// Walks fill her movement minutes, as before the run plan started.
		expect(aerobic(off)).toBe(aerobic(walksOnly));
		// Her choice and the run plan are kept.
		expect(off.profile.runPath).toBe(true);
		expect(asUser(u, () => runningState(now())).plan).not.toBeNull();

		await call(u, "PUT", "/api/settings/ui", { running: true });
		const back = asUser(u, () => healthToday(now())) as HealthDto;
		expect(back.runPath).toBe("active");
		expect(back.queue.filter((q) => q.kind === "run").map((q) => q.id)).toEqual(
			on.queue.filter((q) => q.kind === "run").map((q) => q.id),
		);
		expect(aerobic(back)).toBe(aerobic(on));
		setSystemTime();
	});

	test("two quick toggles both refit her week", async () => {
		setSystemTime(new Date(now()));
		try {
			const u = await onPath();
			await startPlan(u);
			const on = asUser(u, () => healthToday(now())) as HealthDto;
			// Off and back on at once: the last switch wins, and her week matches it.
			const [a, b] = await Promise.all([
				call(u, "PUT", "/api/settings/ui", { running: false }),
				call(u, "PUT", "/api/settings/ui", { running: true }),
			]);
			expect([a.status, b.status]).toEqual([200, 200]);
			const back = asUser(u, () => healthToday(now())) as HealthDto;
			expect(back.runPath).toBe("active");
			expect(back.queue.some((q) => q.kind === "run")).toBe(true);
			expect(aerobic(back)).toBe(aerobic(on));
		} finally {
			setSystemTime();
		}
	});

	test("turning running off and on keeps her moves, skips and done sessions", async () => {
		setSystemTime(new Date(now()));
		try {
			const u = await onPath();
			await startPlan(u);
			const on = asUser(u, () => healthToday(now())) as HealthDto;
			const firstRun = on.queue.find((q) => q.kind === "run" && !q.dropped);
			const walk = on.queue.find((q) => q.kind === "aerobic");
			const sb = on.queue.find((q) => q.id === "S-B");
			expect(firstRun && walk && sb).toBeTruthy();
			const runDay = firstRun?.day as HealthDto["queue"][number]["day"];
			// Her edits: Strength B onto a run's day, a mobility session skipped, a walk done.
			expect(
				(await call(u, "PATCH", "/api/week/items/S-B", { day: runDay })).status,
			).toBe(200);
			expect(
				(await call(u, "PATCH", "/api/week/items/M1", { status: "skipped" }))
					.status,
			).toBe(200);
			expect(
				(
					await call(u, "POST", "/api/activities", {
						kind: "brisk_walk",
						date: todayIso(),
						minutes: walk?.minutes,
						planItem: `${on.weekStart}:${walk?.id}`,
					})
				).status,
			).toBe(200);
			const edits = (h: HealthDto) => {
				expect(h.queue.find((q) => q.id === "S-B")?.day).toBe(runDay);
				expect(h.queue.find((q) => q.id === "M1")?.status).toBe("skipped");
				const w = h.queue.find((q) => q.id === walk?.id);
				expect(w?.done).toBe(true);
				expect(w?.minutes).toBe(walk?.minutes);
			};

			await call(u, "PUT", "/api/settings/ui", { running: false });
			const off = asUser(u, () => healthToday(now())) as HealthDto;
			edits(off);
			expect(off.queue.some((q) => q.kind === "run")).toBe(false);
			// The walks that were runs come back as walks.
			expect(aerobic(off)).toBeGreaterThan(aerobic(on));

			await call(u, "PUT", "/api/settings/ui", { running: true });
			const back = asUser(u, () => healthToday(now())) as HealthDto;
			edits(back);
			expect(back.queue.some((q) => q.kind === "run")).toBe(true);
			expect(aerobic(back)).toBe(aerobic(on));
			// Her moved session keeps its day; the run is placed around it.
			const runDays = back.queue
				.filter((q) => q.kind === "run" && !q.dropped)
				.map((q) => q.day);
			expect(runDays).not.toContain(runDay);
			// The lift still comes first on any shared day.
			for (const r of back.queue.filter((q) => q.kind === "run")) {
				const s = back.queue.findIndex(
					(q) => q.kind === "strength" && q.day === r.day,
				);
				if (s >= 0) expect(s).toBeLessThan(back.queue.indexOf(r));
			}
		} finally {
			setSystemTime();
		}
	});
});

describe("her daily check-in reaches the run plan", () => {
	const TZ = "Europe/Stockholm";
	const ALL = [0, 1, 2, 3, 4, 5, 6] as HealthProfile["days"];
	const MONDAY = Date.parse(
		`${isoOf(weekOf(localDay(Date.now(), TZ)))}T07:00:00Z`,
	);

	/** On the run path with a plan; `at` is 08:00 on the day of her first run. */
	async function onRunDay() {
		const u = createTestUser();
		asUser(u, () =>
			saveGoal(
				{ goal: "health", health: answers({ runPath: true, days: ALL }) },
				MONDAY,
			),
		);
		const res = await call(u, "POST", "/api/running/plan", {
			goal: "5k",
			startDate: isoOf(localDay(MONDAY, TZ)),
			ready: true,
		});
		expect(res.status).toBe(200);
		const first = asUser(u, () => runningState(MONDAY)).week?.runs.find(
			(r) => r.status === "planned" && r.day != null,
		);
		const day = first?.day as number;
		const at = Date.parse(`${isoOf(day)}T07:00:00Z`);
		const run = asUser(u, () => runningState(at)).week?.runs.find(
			(r) => r.day === day,
		);
		expect(run?.status).toBe("planned");
		return { u, day, at, run: run as NonNullable<typeof run> };
	}

	const checkin = (
		u: RequestUser,
		day: number,
		over: Partial<Parameters<typeof saveDailyCheckin>[0]>,
	) =>
		asUser(u, () =>
			saveDailyCheckin({
				date: isoOf(day),
				energy: 4,
				mood: 4,
				sleep: 4,
				ill: "none",
				...over,
			}),
		);

	test("a fever or an illness below the neck blocks today's run, on /run and in her queue", async () => {
		const { u, day, at, run } = await onRunDay();
		checkin(u, day, { ill: "below_neck_or_fever" });
		const s = asUser(u, () => runningState(at));
		const r = s.week?.runs.find((x) => x.key === run.key);
		expect(r?.status).toBe("blocked");
		expect(r?.reasons.some((x) => x.code === "ill_rest")).toBe(true);
		expect(s.todayRun == null || s.todayRun.status === "blocked").toBe(true);
		const h = asUser(u, () => healthToday(at)) as HealthDto;
		const q = h.queue.find((x) => x.run?.key === run.key);
		expect(q?.dropped).toBe(true);
		expect(q?.run?.note).toBe(
			r?.reasons.find((x) => x.code === "ill_rest")?.text ?? "",
		);
		expect(h.nextUp).not.toBe(q?.id);
		// Only that day: tomorrow the run is placed again.
		const next = asUser(u, () => runningState(at + 86_400_000));
		const again = next.week?.runs.find((x) => x.key === run.key);
		expect(again?.status).toBe("planned");
		expect(again?.day).toBeGreaterThan(day);
	});

	for (const [name, over] of [
		["a head cold", { ill: "above_neck" as const }],
		["a low day", { energy: 1, mood: 1, sleep: 1 }],
	] as const)
		test(`${name} makes today's run easy and shorter, the same on /run and in her queue`, async () => {
			const { u, day, at, run } = await onRunDay();
			checkin(u, day, over);
			const r = asUser(u, () => runningState(at)).week?.runs.find(
				(x) => x.key === run.key,
			);
			expect(r?.status).toBe("planned");
			expect(r?.reasons.some((x) => x.code === "readiness_low")).toBe(true);
			expect(r?.minutes).toBeLessThan(run.minutes);
			const h = asUser(u, () => healthToday(at)) as HealthDto;
			const q = h.queue.find((x) => x.run?.key === run.key);
			expect(q?.minutes).toBe(r?.minutes);
		});

	for (const [name, over, options] of [
		[
			"a low day",
			{ energy: 1, mood: 1, sleep: 1 },
			["easy_run", "walk_only", "rest"],
		],
		[
			"a head cold",
			{ ill: "above_neck" as const },
			["easy_run", "walk_only", "rest"],
		],
		["a fever", { ill: "below_neck_or_fever" as const }, ["rest"]],
	] as const)
		test(`${name}: Today and /run offer the same options and minutes`, async () => {
			const { u, day, at, run } = await onRunDay();
			checkin(u, day, over);
			const s = asUser(u, () => runningState(at));
			const h = asUser(u, () => healthToday(at)) as HealthDto;
			expect(s.dayAdjust?.options).toEqual([...options]);
			expect(h.runDay).toEqual(s.dayAdjust);
			// Next up, when it is the run, uses the same.
			const next = h.queue.find((q) => q.id === h.nextUp);
			if (next?.kind === "run") expect(h.adjust).toEqual(s.dayAdjust);
			// The run on /run, its card and her week item: the same minutes.
			const r = s.week?.runs.find((x) => x.key === run.key);
			expect(s.todayRun?.key).toBe(run.key);
			expect(s.todayRun?.minutes).toBe(r?.minutes);
			expect(h.queue.find((q) => q.run?.key === run.key)?.minutes).toBe(
				r?.minutes,
			);
		});

	test("walk only takes the run: tomorrow it isn't shown again and the week keeps its days", async () => {
		const { u, day, at, run } = await onRunDay();
		checkin(u, day, { energy: 1, mood: 1, sleep: 1 });
		const before = asUser(u, () => runningState(at));
		const rest = (before.week?.runs ?? []).filter(
			(r) => r.key !== run.key && r.status === "planned",
		);
		expect(rest.length).toBeGreaterThan(0);
		// Walk only, as Today and /run log it: a walk against the run's queue item. Logged on the
		// run's day: the API only takes dates within a day of today, so the clock is set there.
		setSystemTime(new Date(at));
		const walked = await call(u, "POST", "/api/activities", {
			kind: "brisk_walk",
			date: isoOf(day),
			minutes: run.minutes,
			intensity: "moderate",
			planItem: `${isoOf(before.week?.start as number)}:${runItemId(run.index)}`,
		}).finally(() => setSystemTime());
		expect(walked.status).toBe(200);

		const next = asUser(u, () => runningState(at + 86_400_000));
		const r = next.week?.runs.find((x) => x.key === run.key);
		// Handled on the day she walked: not placed again, not today's or the next run.
		expect(r?.status).toBe("done");
		expect(r?.day).toBe(day);
		expect(r?.doneRunId).toBeNull();
		expect(next.todayRun?.key).not.toBe(run.key);
		expect(next.nextRun?.key).not.toBe(run.key);
		// The rest of the week keeps its days, and none is pushed out.
		for (const x of rest)
			expect(next.week?.runs.find((y) => y.key === x.key)?.day).toBe(x.day);
		expect(next.week?.dropped ?? []).toEqual([]);
		// Not a run: nothing logged, and the caps still see no run in the last 30 days.
		expect(next.recent).toEqual([]);
		for (const x of next.week?.runs ?? [])
			if (x.status === "planned")
				expect(x.minutes).toBeLessThanOrEqual(FIRST_RUN_ALLOWANCE.minutes);
		// Her week shows it done too.
		const h = asUser(u, () => healthToday(at + 86_400_000)) as HealthDto;
		expect(h.queue.find((q) => q.id === runItemId(run.index))?.done).toBe(true);
	});

	test("a normal check-in changes nothing", async () => {
		const { u, day, at, run } = await onRunDay();
		checkin(u, day, {});
		const r = asUser(u, () => runningState(at)).week?.runs.find(
			(x) => x.key === run.key,
		);
		expect(r?.minutes).toBe(run.minutes);
		expect(r?.reasons.some((x) => x.code === "readiness_low")).toBe(false);
	});
});

const sumRuns = (h: HealthDto) =>
	h.queue
		.filter((q) => q.kind === "run" && !q.dropped)
		.reduce((n, q) => n + q.minutes, 0);

describe("health reminders", () => {
	const DAY = 86_400_000;
	const T0 = Date.parse("2026-01-05T10:00:00Z");

	test("the yearly re-screen shows on Today, can be dismissed, and comes back", async () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, T0));
		const at = T0 + 366 * DAY;
		const h = asUser(u, () => healthToday(at)) as HealthDto;
		expect(h.reminders.map((r) => r.kind)).toEqual(["rescreen"]);
		asUser(u, () => dismissReminder("rescreen", at));
		expect((asUser(u, () => healthToday(at)) as HealthDto).reminders).toEqual(
			[],
		);
		const next = asUser(u, () => healthToday(at + 28 * DAY)) as HealthDto;
		expect(next.reminders.map((r) => r.kind)).toEqual(["rescreen"]);
		// Going through the screen again (same answers) restarts the clock.
		asUser(u, () =>
			saveGoal(
				{ goal: "health", health: answers(), reviewed: ["screen"] },
				at + 28 * DAY,
			),
		);
		expect(
			(asUser(u, () => healthToday(at + 29 * DAY)) as HealthDto).reminders,
		).toEqual([]);
	});

	test("dismissing over HTTP: unknown kinds are refused, ones not due are 404", async () => {
		const u = createTestUser();
		asUser(u, () =>
			saveGoal({ goal: "health", health: answers() }, Date.now()),
		);
		expect(
			(await call(u, "POST", "/api/reminders/rescreen/dismiss", {})).status,
		).toBe(404);
		expect(
			(await call(u, "POST", "/api/reminders/nope/dismiss", {})).status,
		).toBe(400);
	});

	test("pregnancy: every four weeks from her latest answer; a reviewed answer resets it", () => {
		const u = createTestUser();
		const preg = answers({
			pregnancy: { status: "pregnant", since: null, due: "2026-09-01" },
		});
		const saved = asUser(u, () =>
			saveGoal({ goal: "health", health: preg }, T0),
		);
		expect(saved.health?.pregnancy.since).toBe("2026-01-05");
		const at = T0 + 28 * DAY;
		expect(
			(asUser(u, () => healthToday(at)) as HealthDto).reminders.map(
				(r) => r.kind,
			),
		).toEqual(["pregnancy"]);
		// Saving other answers keeps the date; reviewing the pregnancy step moves it.
		asUser(u, () => saveGoal({ goal: "health", health: preg }, at));
		expect(
			(asUser(u, () => healthToday(at)) as HealthDto).reminders.length,
		).toBe(1);
		asUser(u, () =>
			saveGoal({ goal: "health", health: preg, reviewed: ["pregnancy"] }, at),
		);
		expect((asUser(u, () => healthToday(at)) as HealthDto).reminders).toEqual(
			[],
		);
	});

	test("web push: once per occurrence, in the day, only when a device took it", async () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, T0));
		// 366 days on, 11:00 in Stockholm.
		const day = T0 + 366 * DAY;
		const sent: string[] = [];
		const ok = async (m: { tag?: string }) => {
			sent.push(m.tag ?? "");
			return 1;
		};
		const none = async () => 0;
		expect(await asUser(u, () => pushReminders(day, none))).toBe(0);
		expect(await asUser(u, () => pushReminders(day, ok))).toBe(1);
		expect(sent).toEqual(["health-rescreen"]);
		// Already pushed: not again for this occurrence.
		expect(await asUser(u, () => pushReminders(day + 3600_000, ok))).toBe(0);
		// Not at night, her time (03:00 in Stockholm).
		const night = Date.parse("2027-02-02T02:00:00Z");
		expect(await asUser(u, () => pushReminders(night, ok))).toBe(0);
		// The next occurrence is pushed again.
		expect(await asUser(u, () => pushReminders(day + 28 * DAY, ok))).toBe(1);
		// A dismissed one isn't pushed.
		asUser(u, () => dismissReminder("rescreen", day + 56 * DAY));
		expect(await asUser(u, () => pushReminders(day + 56 * DAY, ok))).toBe(0);
		// Without push set up, nothing is sent.
		expect(await asUser(u, () => pushReminders(day + 84 * DAY, null))).toBe(0);
	});
});
