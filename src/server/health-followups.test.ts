// Show/hide switches, gym defaults for health users, the walk-run path in the week queue and
// the health reminders.
import { beforeAll, describe, expect, test } from "bun:test";
import { db } from "#/db/index.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "#/engine/health/profile.ts";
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
import { healthToday, saveGoal } from "./health.ts";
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
});

const sumRuns = (h: HealthDto) =>
	h.queue
		.filter((q) => q.kind === "run" && !q.dropped)
		.reduce((n, q) => n + q.minutes, 0);
