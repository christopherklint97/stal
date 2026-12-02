import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	exercises,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { ladderExerciseIds } from "#/engine/health/ladders.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "#/engine/health/profile.ts";
import { prescribe } from "#/engine/progression.ts";
import { isoOf, localDay } from "#/engine/run/days.ts";
import { withDefaults } from "#/engine/settings.ts";
import { setModeOf } from "#/lib/workout.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { listExercises } from "./exercises.ts";
import {
	goalOf,
	healthToday,
	logActivity,
	saveDailyCheckin,
	saveGoal,
	setOverride,
	updateItem,
} from "./health.ts";

beforeAll(() => ensureExercises(db));

const MON = Date.parse("2026-11-30T08:00:00Z");
const DAY = 86_400_000;

/** The second user's answers: gym and home, dumbbells, bands and a mat; logs by hand. */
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
			dumbbellsKg: [4, 6, 8],
			kettlebellsKg: [],
			gym: "occasionally" as const,
		},
		days: [0, 2, 4, 5] as HealthProfile["days"],
		gymDays: [2] as HealthProfile["gymDays"],
		minutes: 45 as const,
		activity: {
			days: 2,
			minutes: 40,
			strengthDays: 1 as const,
			walk30: "yes" as const,
		},
		tz: "Europe/Stockholm",
		...over,
	};
	const { at: _a, ...screen } = rest.screen;
	return { ...rest, screen };
}

const call = async (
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
		data: (await res.json().catch(() => null)) as unknown,
	};
};

/** A finished session from a queue item, with completed sets per slot. */
function logSession(
	user: RequestUser,
	at: number,
	planItem: string | null,
	entries: {
		slot: string;
		exerciseId: string;
		reps: number[];
		effort?: string;
		band?: string;
	}[],
) {
	const sid = crypto.randomUUID();
	db.insert(sessions)
		.values({
			userId: user.id,
			id: sid,
			title: "S",
			startedAt: at,
			endedAt: at + 30 * 60_000,
			tz: "Europe/Stockholm",
			planItem,
			updatedAt: at,
		})
		.run();
	for (const [i, e] of entries.entries()) {
		const eid = crypto.randomUUID();
		db.insert(sessionExercises)
			.values({
				userId: user.id,
				id: eid,
				sessionId: sid,
				exerciseId: e.exerciseId,
				position: i,
				slot: e.slot,
				effort: e.effort ?? "good",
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
					band: e.band ?? null,
					completedAt: at + j,
					updatedAt: at,
				})
				.run();
	}
}

describe("curated seed", () => {
	test("every ladder exercise exists, with Swedish names and the right load type", () => {
		const ids = ladderExerciseIds();
		const rows = db.select().from(exercises).all();
		const byId = new Map(rows.map((r) => [r.id, r]));
		const missing = ids.filter((id) => !byId.has(id));
		expect(missing).toEqual([]);
		for (const id of ids) expect(byId.get(id)?.nameSv).toBeTruthy();
		expect(byId.get("stal-seated-band-row")?.loadType).toBe("band");
		expect(byId.get("Band_Pull_Apart")?.loadType).toBe("band");
		expect(byId.get("Bodyweight_Walking_Lunge")?.loadType).toBe("bodyweight");
		expect(byId.get("Goblet_Squat")).toMatchObject({
			equipment: "dumbbell",
			loadType: "dumbbell",
		});
		expect(byId.get("Superman")?.category).toBe("strength");
		expect(byId.get("Side_Bridge")?.instructions.length).toBeGreaterThan(0);
		expect(byId.get("stal-bird-dog")?.source).toBe("stal");
	});
});

describe("band and bodyweight loads are for the health plan", () => {
	const IDS = [
		"Band_Pull_Apart", // dataset "bands"
		"stal-seated-band-row", // curated band work
		"Bodyweight_Walking_Lunge", // no equipment listed
		"Hyperextensions_Back_Extensions", // curated fix: "other" → bodyweight
		"Pushups", // "body only", bodyweight as before
	];
	const loads = (u: RequestUser) =>
		asUser(u, () =>
			Object.fromEntries(listExercises(IDS).map((e) => [e.id, e.loadType])),
		);

	test("an owner on the strength goal still logs kg × reps on reclassified entries", () => {
		const owner = createTestUser();
		expect(loads(owner)).toEqual({
			Band_Pull_Apart: "other",
			"stal-seated-band-row": "other",
			Bodyweight_Walking_Lunge: "other",
			Hyperextensions_Back_Extensions: "other",
			Pushups: "bodyweight",
		});
		const ex = asUser(owner, () => listExercises(["Band_Pull_Apart"])[0]);
		expect(setModeOf([], ex, false)).toBe("kg");
		// The strength engine keeps its kg prescription for it.
		const p = prescribe({
			now: 0,
			plan: {
				sets: 3,
				repMin: 8,
				repMax: 12,
				targetRir: 2,
				targetLoadKg: 20,
				role: "accessory",
			},
			loadType: ex?.loadType ?? "other",
			lowerBody: false,
			phase: null,
			state: undefined,
			baselineE1rm: null,
			settings: withDefaults(null),
		});
		expect(p.sets.every((s) => s.kg != null && s.kg > 0)).toBe(true);
	});

	test("the health plan sees band and bodyweight loads", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		expect(loads(u)).toEqual({
			Band_Pull_Apart: "band",
			"stal-seated-band-row": "band",
			Bodyweight_Walking_Lunge: "bodyweight",
			Hyperextensions_Back_Extensions: "bodyweight",
			Pushups: "bodyweight",
		});
		const ex = asUser(u, () => listExercises(["Band_Pull_Apart"])[0]);
		expect(setModeOf([], ex, true)).toBe("band");
	});
});

describe("goal profile", () => {
	test("onboarding saves the goal; the strength profile has no health state", async () => {
		const u = createTestUser();
		expect(asUser(u, () => healthToday(MON))).toBeNull();
		const bad = await call(u, "PUT", "/api/goal", {
			goal: "health",
			health: { ...answers(), days: [] },
		});
		expect(bad.status).toBe(400);
		const ok = await call(u, "PUT", "/api/goal", {
			goal: "health",
			health: answers(),
		});
		expect(ok.status).toBe(200);
		expect(asUser(u, () => goalOf().goal)).toBe("health");
		const back = await call(u, "PUT", "/api/goal", { goal: "strength" });
		expect(back.status).toBe(200);
		expect(asUser(u, () => healthToday(MON))).toBeNull();
	});

	test("the 5K offer is dropped when running isn't allowed", () => {
		const u = createTestUser();
		const g = asUser(u, () =>
			saveGoal(
				{
					goal: "health",
					health: answers({
						runPath: true,
						pregnancy: { status: "pregnant", since: null, due: null },
					}),
				},
				MON,
			),
		);
		expect(g.health?.runPath).toBe(false);
	});
});

describe("the week", () => {
	test("Monday: a queue with Next up, sessions with a 10-minute version", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		const h = asUser(u, () => healthToday(MON));
		if (!h) throw new Error("no health state");
		expect(h.weekStart).toBe("2026-11-30");
		expect(h.mode).toBe("normal");
		expect(h.nextUp).toBe("S-A");
		expect(h.targets.strengthN).toBe(2);
		const a = h.sessions["S-A"];
		expect(a?.short.exercises.length).toBe(4);
		expect(a?.short.rounds).toBe(2);
		// Monday is a home day: dumbbell-level ladders; Wednesday is the gym.
		expect(a?.full.exercises[0]?.slot).toBe("squat@db");
		// New rungs start on her lightest band and, at home, her lightest dumbbells.
		const loadType = new Map(
			db
				.select()
				.from(exercises)
				.all()
				.map((r) => [r.id, r.loadType]),
		);
		const planned = Object.values(h.sessions).flatMap((x) => x.full.exercises);
		const banded = planned.filter((e) => loadType.get(e.exerciseId) === "band");
		expect(banded.length).toBeGreaterThan(0);
		for (const e of banded) expect(e.band).toBe("light");
		for (const e of planned.filter(
			(e) =>
				loadType.get(e.exerciseId) === "dumbbell" && !e.slot.endsWith("@gym"),
		))
			expect(e.loadKg).toBe(4);
	});

	test("a done session moves Next up; activities count as movement", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		logSession(u, MON, "2026-11-30:S-A", [
			{ slot: "squat@db", exerciseId: "Bodyweight_Squat", reps: [12, 12] },
			{ slot: "push@db", exerciseId: "Incline_Push-Up", reps: [10, 10] },
			{ slot: "hinge@db", exerciseId: "Butt_Lift_Bridge", reps: [12, 12] },
			{
				slot: "pull@db",
				exerciseId: "Band_Pull_Apart",
				reps: [15, 15],
				band: "light",
			},
		]);
		asUser(u, () =>
			logActivity({ kind: "brisk_walk", date: "2026-11-30", minutes: 30 }),
		);
		asUser(u, () =>
			logActivity({ kind: "stairs", date: "2026-11-30", minutes: 5 }),
		);
		const h = asUser(u, () => healthToday(MON + 3 * 3_600_000));
		if (!h) throw new Error("no health state");
		expect(h.queue.find((q) => q.id === "S-A")?.done).toBe(true);
		expect(h.progress.strength).toBe(1);
		expect(h.progress.movementMin).toBe(40);
		expect(h.queue.find((q) => q.id === h.nextUp)?.kind).not.toBe("strength");
	});

	test("missed sessions reshuffle; skipping one takes it off the list", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		asUser(u, () => healthToday(MON));
		const fri = MON + 4 * DAY;
		const h = asUser(u, () => healthToday(fri));
		if (!h) throw new Error("no health state");
		const open = h.queue.filter(
			(q) => !q.done && !q.dropped && q.status === "planned",
		);
		expect(open.every((q) => q.day >= 4)).toBe(true);
		expect(open.some((q) => q.kind === "strength")).toBe(true);
		expect(h.reasons.length).toBeGreaterThan(0);
		const first = h.nextUp;
		if (!first) throw new Error("no next up");
		asUser(u, () => updateItem(first, { status: "skipped" }, fri));
		expect(asUser(u, () => healthToday(fri))?.nextUp).not.toBe(first);
	});

	test("progression replays her logged sets: two top sessions move to a harder rung", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		const before = asUser(u, () => healthToday(MON - 21 * DAY + 3600_000));
		const push = before?.sessions["S-A"]?.full.exercises.find(
			(e) => e.slot === "push@db",
		);
		if (!push) throw new Error("no push slot");
		for (const d of [14, 10, 7])
			logSession(u, MON - d * DAY, null, [
				{
					slot: "push@db",
					exerciseId: push.exerciseId,
					reps: [15, 15],
					effort: "good",
				},
			]);
		const after = asUser(u, () => healthToday(MON));
		const next = after?.sessions["S-A"]?.full.exercises.find(
			(e) => e.slot === "push@db",
		);
		expect(next?.exerciseId).not.toBe(push.exerciseId);
		expect(next?.reason).toBe("NEXT_VARIATION");
	});

	test("a swap uses its own rung's target and load, and expires with her ladder", () => {
		const u = createTestUser();
		const active = {
			activity: {
				days: 5,
				minutes: 40,
				strengthDays: 1 as const,
				walk30: "yes" as const,
			},
		};
		asUser(u, () => saveGoal({ goal: "health", health: answers(active) }, MON));
		const slot = (id: string) =>
			asUser(u, () => healthToday(MON))?.sessions["S-A"]?.full.exercises.find(
				(e) => e.slot === id,
			);
		// Active start: rung 3 of pull@db is the band pull-apart.
		expect(slot("pull@db")?.exerciseId).toBe("Band_Pull_Apart");
		asUser(u, () => {
			setOverride("pull@db", "stal-prone-ytw");
			// A "swap" to a harder rung is never used.
			setOverride("push@db", "Dumbbell_Floor_Press");
		});
		const easier = slot("pull@db");
		expect(easier).toMatchObject({
			exerciseId: "stal-prone-ytw",
			band: null,
			loadKg: null,
			target: 8,
			reason: "SWAPPED",
		});
		expect(slot("push@db")?.exerciseId).not.toBe("Dumbbell_Floor_Press");
		// Without bands the banded row she swapped to is off her ladder: the swap lapses.
		asUser(u, () => setOverride("pull@db", "stal-seated-band-row"));
		expect(slot("pull@db")?.exerciseId).toBe("stal-seated-band-row");
		expect(slot("pull@db")?.band).toBe("light");
		const base = answers(active);
		asUser(u, () =>
			saveGoal(
				{
					goal: "health",
					health: answers({
						...active,
						equipment: {
							...base.equipment,
							items: ["dumbbells", "mat"],
							bands: [],
						},
					}),
				},
				MON,
			),
		);
		const after = slot("pull@db");
		expect(after?.exerciseId).not.toBe("stal-seated-band-row");
		expect(after?.reason).not.toBe("SWAPPED");
	});

	test("chest pain on the screen: no plan until she has been assessed", () => {
		const u = createTestUser();
		const screen = {
			answers: {
				heart: false,
				chest_pain: true,
				dizziness: false,
				chronic: false,
				medication: false,
				joint: false,
				supervised: false,
			},
			cleared: null,
			assessed: false,
			regions: [],
		};
		asUser(u, () =>
			saveGoal(
				{ goal: "health", health: answers({ screen: { ...screen, at: 0 } }) },
				MON,
			),
		);
		const h = asUser(u, () => healthToday(MON));
		expect(h?.mode).toBe("blocked");
		expect(h?.queue).toEqual([]);
		expect(h?.nextUp).toBeNull();
	});

	test("a partly answered screen: an urgent yes still pauses the plan, and the regions stay", async () => {
		const u = createTestUser();
		const res = await call(u, "PUT", "/api/goal", {
			goal: "health",
			health: answers({
				screen: {
					answers: {
						heart: false,
						chest_pain: true,
						dizziness: false,
						chronic: false,
						medication: false,
						joint: true,
						supervised: null,
					},
					cleared: null,
					assessed: false,
					regions: ["knee"],
					at: 0,
				},
			}),
		});
		expect(res.status).toBe(200);
		const p = asUser(u, () => goalOf().health);
		expect(p?.screen.answers?.chest_pain).toBe(true);
		expect(p?.screen.answers?.supervised).toBeNull();
		expect(p?.screen.regions).toEqual(["knee"]);
		expect(asUser(u, () => healthToday(MON))?.mode).toBe("blocked");
	});

	test("check-ins and activities need a real date within a day of today", async () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		// Her today in her time zone, n days away.
		const day = (n: number) =>
			isoOf(localDay(Date.now(), "Europe/Stockholm") + n);
		const checkin = (date: string) =>
			call(u, "PUT", "/api/checkins", {
				date,
				energy: 3,
				mood: 3,
				sleep: 3,
				ill: "none",
			});
		const walk = (date: string) =>
			call(u, "POST", "/api/activities", {
				kind: "brisk_walk",
				date,
				minutes: 20,
			});
		for (const bad of ["2026-13-01", "2026-02-30", day(-5)]) {
			expect((await checkin(bad)).status).toBe(400);
			expect((await walk(bad)).status).toBe(400);
		}
		const today = day(0);
		expect((await checkin(today)).status).toBe(200);
		expect((await walk(today)).status).toBe(200);
		expect((await walk(day(-1))).status).toBe(200);
	});

	test("a low check-in offers the short, easy version first; ill means rest", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		asUser(u, () =>
			saveDailyCheckin({
				date: "2026-11-30",
				energy: 1,
				mood: 2,
				sleep: 2,
				ill: "none",
			}),
		);
		const h = asUser(u, () => healthToday(MON));
		expect(h?.adjust?.level).toBe("low");
		expect(h?.adjust?.options[0]).toBe("short_easy");
		expect(
			h?.sessions["S-A"]?.short.exercises.every((e) => e.targetRir === 4),
		).toBe(true);
		asUser(u, () =>
			saveDailyCheckin({
				date: "2026-11-30",
				energy: 3,
				mood: 3,
				sleep: 3,
				ill: "below_neck_or_fever",
			}),
		);
		expect(asUser(u, () => healthToday(MON))?.adjust?.options).toEqual([
			"rest",
		]);
	});

	test("ten low days in two weeks: the referral flag and a maintenance week", () => {
		const u = createTestUser();
		asUser(u, () => saveGoal({ goal: "health", health: answers() }, MON));
		for (let i = 1; i <= 12; i++)
			asUser(u, () =>
				saveDailyCheckin({
					date: new Date(MON - i * DAY).toISOString().slice(0, 10),
					energy: 2,
					mood: 3,
					sleep: 3,
					ill: "none",
				}),
			);
		const h = asUser(u, () => healthToday(MON));
		expect(h?.flags).toContain("PERSISTENT_LOW_ENERGY");
		expect(h?.reasons).toContain("MAINTENANCE");
		expect(
			db.select().from(sessions).where(eq(sessions.userId, u.id)).all(),
		).toEqual([]);
	});
});
