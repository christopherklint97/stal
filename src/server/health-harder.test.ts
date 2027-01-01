import { beforeAll, describe, expect, test } from "bun:test";
import { db } from "#/db/index.ts";
import { sessionExercises, sessions, setLogs } from "#/db/schema/index.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
	packScreen,
} from "#/engine/health/profile.ts";
import type { ExerciseDetail, HarderDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { healthToday, saveGoal } from "./health.ts";

beforeAll(() => ensureExercises(db));

const MON = Date.parse("2026-11-30T08:00:00Z");
const DAY = 86_400_000;

/** The second user: no activity or strength yet, dumbbells, bands and a mat, 20 minutes. */
function answers(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(MON);
	const { onboardedAt: _o, ...rest } = {
		...p,
		equipment: {
			items: [
				"bands",
				"dumbbells",
				"mat",
			] as HealthProfile["equipment"]["items"],
			bands: ["light", "medium", "heavy"],
			dumbbellsKg: [3, 5, 10],
			kettlebellsKg: [],
			gym: "never" as const,
		},
		days: [0, 2, 4] as HealthProfile["days"],
		gymDays: [] as HealthProfile["gymDays"],
		minutes: 20 as const,
		activity: {
			days: 0,
			minutes: 0,
			strengthDays: 0 as const,
			walk30: "yes" as const,
		},
		tz: "Europe/Stockholm",
		...over,
	};
	const { at: _a, ...screen } = rest.screen;
	return { ...rest, screen };
}

const call = async <T>(user: RequestUser, path: string, data?: unknown) => {
	const res = await handleApi(
		new Request(`http://127.0.0.1:3290${path}`, {
			method: data === undefined ? "GET" : "POST",
			headers: headersFor(user),
			body: data === undefined ? undefined : JSON.stringify(data),
		}),
	);
	return { status: res.status, data: (await res.json()) as T };
};

const slotIn = (u: RequestUser, slot: string, now = MON) =>
	asUser(u, () => healthToday(now))?.sessions["S-A"]?.full.exercises.find(
		(e) => e.slot === slot,
	);

function logSession(
	user: RequestUser,
	at: number,
	e: { slot: string; exerciseId: string; reps: number[]; effort: string },
) {
	const sid = crypto.randomUUID();
	db.insert(sessions)
		.values({
			userId: user.id,
			id: sid,
			title: "S",
			startedAt: at,
			endedAt: at + 20 * 60_000,
			tz: "Europe/Stockholm",
			planItem: null,
			updatedAt: at,
		})
		.run();
	const eid = crypto.randomUUID();
	db.insert(sessionExercises)
		.values({
			userId: user.id,
			id: eid,
			sessionId: sid,
			exerciseId: e.exerciseId,
			position: 0,
			slot: e.slot,
			effort: e.effort,
			updatedAt: at,
		})
		.run();
	for (const [j, r] of e.reps.entries())
		db.insert(setLogs)
			.values({
				userId: user.id,
				id: crypto.randomUUID(),
				sessionId: sid,
				sessionExerciseId: eid,
				exerciseId: e.exerciseId,
				position: j,
				reps: r,
				completedAt: at + j,
				updatedAt: at,
			})
			.run();
}

describe("harder version on request", () => {
	test("the second user's chair squat: preview, confirm, and the plan keeps it", async () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		expect(slotIn(u, "squat@db")?.exerciseId).toBe("stal-sit-to-stand");
		const preview = await call<HarderDto>(u, "/api/week/harder", {
			slot: "squat@db",
		});
		expect(preview.status).toBe(200);
		expect(preview.data).toMatchObject({
			ok: true,
			from: "stal-sit-to-stand",
			to: "Bodyweight_Squat",
			toTempo: null,
			planned: null,
		});
		// A preview changes nothing.
		expect(slotIn(u, "squat@db")?.exerciseId).toBe("stal-sit-to-stand");
		const applied = await call<HarderDto>(u, "/api/week/harder", {
			slot: "squat@db",
			apply: true,
		});
		expect(applied.data).toMatchObject({
			ok: true,
			to: "Bodyweight_Squat",
			planned: { exerciseId: "Bodyweight_Squat", reason: "HARDER" },
		});
		const now = slotIn(u, "squat@db");
		expect(now?.exerciseId).toBe("Bodyweight_Squat");
		expect(now?.target).toBe(15);
		expect(now?.reason).toBe("HARDER");
		// Next step from there is the dumbbell version: slow and band squats don't stand between.
		const next = await call<HarderDto>(u, "/api/week/harder", {
			slot: "squat@db",
		});
		expect(next.data).toMatchObject({
			ok: true,
			from: "Bodyweight_Squat",
			to: "Goblet_Squat",
			toTempo: null,
		});
		// Logging the new exercise continues from the new rung.
		logSession(u, Date.now() + 60_000, {
			slot: "squat@db",
			exerciseId: "Bodyweight_Squat",
			reps: [12, 12, 11],
			effort: "good",
		});
		const after = slotIn(u, "squat@db", Date.now() + DAY);
		expect(after?.exerciseId).toBe("Bodyweight_Squat");
		expect(after?.reason).toBe("ADD_REP");
	});

	test("light mode and an amber region keep the same-or-easier rule", async () => {
		const light = createTestUser();
		const base = answers();
		/** A joint yes on the screen, as onboarding sends it. */
		const packScreenInput = (f: Parameters<typeof packScreen>[1]) =>
			packScreen({ joint: true }, f);
		const screen = packScreenInput({
			cleared: "no",
			assessed: false,
			regions: [],
		});
		asUser(light, () =>
			saveGoal({ goal: "health", health: { ...base, screen } }, MON),
		);
		const refused = await call<HarderDto>(light, "/api/week/harder", {
			slot: "squat@db",
			apply: true,
		});
		expect(refused.data.ok).toBe(false);
		if (!refused.data.ok)
			expect(refused.data.message).toMatch(/same or an easier version/);
		expect(slotIn(light, "squat@db")?.exerciseId).toBe("stal-sit-to-stand");

		const knee = createTestUser();
		asUser(knee, () =>
			saveGoal(
				{
					goal: "health",
					health: {
						...base,
						screen: packScreenInput({
							cleared: "yes",
							assessed: false,
							regions: ["knee"],
						}),
					},
				},
				MON,
			),
		);
		const squat = await call<HarderDto>(knee, "/api/week/harder", {
			slot: "squat@db",
		});
		expect(squat.data.ok).toBe(false);
		const push = await call<HarderDto>(knee, "/api/week/harder", {
			slot: "push@db",
		});
		expect(push.data).toMatchObject({ ok: true, from: "stal-wall-push-up" });
	});

	test("a bad slot or a strength-goal account gets a refusal, nothing changes", async () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		const bad = await call<HarderDto>(u, "/api/week/harder", {
			slot: "nope@db",
		});
		expect(bad.data.ok).toBe(false);
		const strength = createTestUser();
		const res = await call<{ error: string }>(strength, "/api/week/harder", {
			slot: "squat@db",
		});
		expect(res.status).toBe(409);
	});

	test("fast start: an easy first time at the top moves two rungs, never past the movement itself", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		logSession(u, MON - 2 * DAY, {
			slot: "squat@db",
			exerciseId: "stal-sit-to-stand",
			reps: [15, 15, 15],
			effort: "easy",
		});
		// The second step would be a goblet squat; she hasn't done the squat itself yet.
		const s = slotIn(u, "squat@db", MON);
		expect(s?.exerciseId).toBe("Bodyweight_Squat");
		expect(s?.tempo).toBeNull();
		expect(s?.reason).toBe("CALIBRATE_UP");
		// At 65+ the legs keep the one-rung step (and start one easier already).
		const older = createTestUser();
		asUser(older, () =>
			saveGoal({ goal: "health", health: answers({ ageBand: "65+" }) }, MON),
		);
		logSession(older, MON - 2 * DAY, {
			slot: "push@db",
			exerciseId: "stal-wall-push-up",
			reps: [15, 15, 15],
			effort: "easy",
		});
		logSession(older, MON - 2 * DAY, {
			slot: "squat@db",
			exerciseId: "stal-sit-to-stand",
			reps: [15, 15, 15],
			effort: "easy",
		});
		expect(slotIn(older, "squat@db", MON)?.exerciseId).toBe("Bodyweight_Squat");
		expect(slotIn(older, "squat@db", MON)?.tempo).toBeNull();
		// Push isn't lower body: two rungs at 65+ too.
		expect(slotIn(older, "push@db", MON)?.exerciseId).toBe("stal-knee-push-up");
	});
});

describe("how to do it", () => {
	test("exercise detail carries pictures for dataset exercises only", async () => {
		const u = createTestUser();
		const squat = await call<ExerciseDetail>(
			u,
			"/api/exercises/Bodyweight_Squat",
		);
		expect(squat.data.exercise.images).toEqual([
			"/exercise-images/Bodyweight_Squat/0.jpg",
			"/exercise-images/Bodyweight_Squat/1.jpg",
		]);
		expect(squat.data.exercise.instructions.length).toBeGreaterThan(0);
		const chair = await call<ExerciseDetail>(
			u,
			"/api/exercises/stal-sit-to-stand",
		);
		expect(chair.data.exercise.images).toEqual([]);
		expect(chair.data.exercise.instructions.length).toBeGreaterThan(0);
	});
});
