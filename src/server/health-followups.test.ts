// Show/hide switches, gym defaults for health users, the walk-run path in the week queue and
// the health reminders.
import { beforeAll, describe, expect, test } from "bun:test";
import { db } from "#/db/index.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "#/engine/health/profile.ts";
import {
	DEFAULT_SETTINGS,
	DEFAULT_UI,
	type GymSettings,
	HEALTH_GYM_DEFAULTS,
	type UiPrefs,
} from "#/engine/settings.ts";
import type { Bootstrap } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { saveGoal } from "./health.ts";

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
