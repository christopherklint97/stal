// Gym days end to end: one gym day a week with the rest at home (the usual case) and two, what
// the first session holds, how the weights rise over weeks of logs, and who starts on the lightest.
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	painFlags,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { hasHarder } from "#/engine/health/ladders.ts";
import {
	CAN_DO,
	defaultHealthProfile,
	type HealthProfile,
	packScreen,
} from "#/engine/health/profile.ts";
import { legsLead, type PlannedExercise } from "#/engine/health/session.ts";
import type { Region } from "#/engine/red-flags.ts";
import { en } from "#/i18n/en.ts";
import { sv } from "#/i18n/sv.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import {
	healthToday,
	logActivity,
	overrides,
	saveGoal,
	setOverride,
} from "./health.ts";
import { harderVersion } from "./health-drafts.ts";

beforeAll(() => ensureExercises(db));

const DAY = 86_400_000;
const MON = Date.parse("2026-11-30T09:00:00Z");
/** The gym day of the general answers below: Friday. */
const GYM = MON + 4 * DAY;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Made-up answers: dumbbells 4/6/12 at home, the gym on Fridays, 30 minutes. */
function answers(over: Partial<HealthProfile> = {}) {
	const { onboardedAt: _o, ...rest } = {
		...defaultHealthProfile(MON),
		equipment: {
			items: ["dumbbells", "mat"] as HealthProfile["equipment"]["items"],
			bands: [],
			dumbbellsKg: [4, 6, 12],
			kettlebellsKg: [],
			gym: "occasionally" as const,
		} as HealthProfile["equipment"],
		days: [1, 3, 4, 5] as HealthProfile["days"],
		gymDays: [4] as HealthProfile["gymDays"],
		minutes: 30 as HealthProfile["minutes"],
		canDo: [...CAN_DO],
		focus: "glutes" as const,
		activity: {
			days: 3,
			minutes: 15,
			strengthDays: 0 as const,
			walk30: "yes" as const,
		},
		tz: "Europe/Stockholm",
		...over,
	};
	const { at: _a, ...screen } = rest.screen;
	return { ...rest, screen };
}

function user(over: Partial<HealthProfile> = {}) {
	const u = createTestUser();
	asUser(u, () => saveGoal({ goal: "health", health: answers(over) }, MON));
	return u;
}

type Done = {
	ex: string;
	slot?: string | null;
	reps: number;
	kg?: number | null;
	sets?: number;
	effort?: string | null;
	/** Reps left per set, or an RPE for all of them. */
	rir?: (number | null)[];
	rpe?: number;
	type?: "drop";
	seconds?: number;
	/** Put in by the user in the workout, in place of this one. */
	instead?: string;
};

const MACHINE = "stal-hip-thrust-machine";
const DUMBBELLS = "Stiff-Legged_Dumbbell_Deadlift";
const BAR = "Romanian_Deadlift";

function log(
	u: RequestUser,
	at: number,
	list: Done[],
	planItem: string | null = null,
) {
	const sid = crypto.randomUUID();
	const base = { userId: u.id, updatedAt: at };
	db.insert(sessions)
		.values({
			...base,
			id: sid,
			title: "S",
			startedAt: at,
			endedAt: at + 30 * 60_000,
			tz: "UTC",
			planItem,
		})
		.run();
	for (const [position, e] of list.entries()) {
		const eid = crypto.randomUUID();
		db.insert(sessionExercises)
			.values({
				...base,
				id: eid,
				sessionId: sid,
				exerciseId: e.ex,
				position,
				slot: e.slot ?? null,
				replacedExerciseId: e.instead ?? null,
				effort: e.effort ?? null,
			})
			.run();
		for (let n = 0; n < (e.sets ?? 2); n++)
			db.insert(setLogs)
				.values({
					...base,
					id: crypto.randomUUID(),
					sessionId: sid,
					sessionExerciseId: eid,
					exerciseId: e.ex,
					position: n,
					reps: e.seconds ? null : e.reps,
					seconds: e.seconds ?? null,
					weightKg: e.kg ?? null,
					rir: e.rir?.[n] ?? null,
					rpe: e.rpe ?? null,
					setType: n > 0 && e.type ? e.type : "working",
					completedAt: at + position,
				})
				.run();
	}
}

const today = (u: RequestUser, now: number) => {
	const h = asUser(u, () => healthToday(now));
	if (!h) throw new Error("no health state");
	return h;
};

type Trained = {
	week: number;
	day: string;
	gym: boolean;
	minutes: number;
	ex: PlannedExercise[];
};

/**
 * Weeks as she would live them: every planned session on its day, each exercise done as asked
 * and rated with `effort`; `skip` leaves a day out.
 */
function live(
	u: RequestUser,
	weeks: number,
	effort: "easy" | "good" | "hard",
	o: {
		from?: number;
		skip?: (week: number, day: number) => boolean;
		reps?: (e: PlannedExercise) => number;
		/** How the gym day feels, if not like the rest. */
		gym?: "easy" | "good" | "hard";
	} = {},
): Trained[] {
	const out: Trained[] = [];
	for (let w = o.from ?? 0; w < (o.from ?? 0) + weeks; w++)
		for (let d = 0; d < 7; d++) {
			const now = MON + (w * 7 + d) * DAY;
			const h = today(u, now);
			if (o.skip?.(w, d)) continue;
			for (const q of h.queue) {
				if (q.day !== d || q.done || q.dropped || q.status !== "planned")
					continue;
				const item = `${h.weekStart}:${q.id}`;
				if (q.kind === "aerobic")
					asUser(u, () =>
						logActivity({
							kind: "brisk_walk",
							date: q.date,
							minutes: q.minutes,
							planItem: item,
						}),
					);
				const plan = h.sessions[q.id]?.full;
				if (!plan || q.kind === "aerobic") continue;
				if (q.kind === "strength")
					out.push({
						week: w + 1,
						day: DAYS[d] as string,
						gym: plan.exercises.some((e) => e.slot.endsWith("@gym")),
						minutes: plan.minutes,
						ex: plan.exercises,
					});
				log(
					u,
					now + 3_600_000 * (q.kind === "strength" ? 1 : 2),
					plan.exercises.map((e) => ({
						ex: e.exerciseId,
						slot: e.slot,
						sets: e.sets,
						reps: o.reps?.(e) ?? e.target,
						seconds: e.timed ? e.target : undefined,
						kg: e.loadKg,
						effort: e.slot.endsWith("@gym") ? (o.gym ?? effort) : effort,
					})),
					item,
				);
			}
		}
	return out;
}

const pattern = (e: PlannedExercise) => e.slot.split("@")[0] as string;
const of = (s: Trained | undefined, p: string) =>
	s?.ex.find((e) => pattern(e) === p);
/** Sets on exercises the glutes drive: hip thrust, squat or lunge, deadlift, hip abduction. */
const gluteSets = (ss: Trained[]) =>
	ss
		.flatMap((s) => s.ex)
		.filter((e) =>
			["glute", "squat", "lunge", "hinge", "abduct"].includes(pattern(e)),
		)
		.reduce((n, e) => n + e.sets, 0);

const flag = (u: RequestUser, region: Region, level = "amber") =>
	db
		.insert(painFlags)
		.values({
			id: crypto.randomUUID(),
			userId: u.id,
			region,
			level,
			rule: "test",
			expiresAt: MON + 30 * DAY,
		})
		.run();

/** The next session at the gym (or at home) as the week has it. */
function strength(u: RequestUser, now: number, gym = true) {
	const h = today(u, now);
	const q = h.queue.find(
		(x) => x.kind === "strength" && !x.done && !x.dropped && x.gym === gym,
	);
	const plan = q && h.sessions[q.id];
	if (!q || !plan) throw new Error(`no ${gym ? "gym" : "home"} session`);
	return { q, ...plan };
}
const table = (ex: PlannedExercise[]) =>
	ex.map((e) => [e.exerciseId, e.loadKg, e.sets, e.target]);
const kgOf = (ss: Trained[], exercise: string) =>
	ss
		.flatMap((s) => s.ex)
		.filter((e) => e.exerciseId === exercise && e.slot.endsWith("@gym"))
		.map((e) => e.loadKg as number);
const rising = (kg: number[]) =>
	kg.every((k, i) => i === 0 || k >= (kg[i - 1] as number));

const slotOf = (u: RequestUser, now: number, p: string) =>
	strength(u, now).full.exercises.find((e) => pattern(e) === p);
const lightScreen = () => {
	const { screen } = defaultHealthProfile(MON);
	return { ...screen, ...packScreen({ chronic: true }, screen) };
};

/** A saved workout at the gym: no slots, so nothing says it was the plan's. */
const SAVED: Done[] = [
	{ ex: MACHINE, reps: 10, kg: 25 },
	{ ex: "Leg_Press", reps: 10, kg: 45 },
	{ ex: BAR, reps: 10, kg: 22.5 },
	{ ex: "Seated_Cable_Rows", reps: 10, kg: 20 },
	{ ex: "Leverage_Chest_Press", reps: 8, kg: 12.5 },
	{ ex: "Thigh_Abductor", reps: 15, kg: 25, sets: 1 },
];

describe("one gym day a week, the rest at home", () => {
	test("the first gym day: version 1 in straight sets on her first weights", () => {
		const { q, full } = strength(user(), GYM);
		expect(q.day).toBe(4);
		expect(table(full.exercises)).toEqual([
			[MACHINE, 20, 2, 10],
			["Leg_Press", 30, 2, 10],
			[BAR, 20, 2, 10],
			["Seated_Cable_Rows", 15, 2, 10],
			["Leverage_Chest_Press", 10, 2, 10],
			["Thigh_Abductor", 20, 1, 12],
		]);
		expect(full.format).toBe("full");
		expect(full.minutes).toBe(30);
		expect(full.exercises.every((e) => !e.supersetGroup)).toBe(true);
		expect(full.exercises[0]?.warmup?.length).toBe(1);
		expect(full.exercises.every((e) => e.restS >= 60 && e.restS <= 120)).toBe(
			true,
		);
	});

	test("the home session keeps her own dumbbells and its circuit", () => {
		const { q, full } = strength(user(), MON, false);
		expect(q.day).toBe(1);
		expect(full.format).toBe("circuit");
		expect(full.rounds).toBe(2);
		expect(full.exercises.map((e) => [e.exerciseId, e.loadKg])).toEqual([
			["stal-dumbbell-hip-thrust", 6],
			["One-Arm_Dumbbell_Row", 6],
			["Goblet_Squat", 6],
			["Dumbbell_Floor_Press", 4],
			["Stiff-Legged_Dumbbell_Deadlift", 6],
			["Plank", null],
		]);
	});

	test("the two versions take turns with the pull and the small one; the big lifts are in both", () => {
		const gym = live(user(), 4, "good").filter((s) => s.gym);
		expect(gym.map((s) => s.day)).toEqual(["Fri", "Fri", "Fri", "Fri"]);
		const second = [
			MACHINE,
			"Leg_Press",
			BAR,
			"Wide-Grip_Lat_Pulldown",
			"Leverage_Chest_Press",
			"One-Legged_Cable_Kickback",
		];
		const first = SAVED.map((e) => e.ex);
		// The small one at the end is there when the minutes allow.
		const main = (s: Trained | undefined) =>
			s?.ex.map((e) => e.exerciseId).slice(0, 5);
		expect(main(gym[0])).toEqual(first.slice(0, 5));
		expect(main(gym[1])).toEqual(second.slice(0, 5));
		expect(main(gym[2])).toEqual(first.slice(0, 5));
		expect(main(gym[3])).toEqual(second.slice(0, 5));
		expect(gym[1]?.ex[5]?.exerciseId).toBe(second[5] as string);
	});

	test("a version she missed comes the next time", () => {
		const u = user();
		const gym = live(u, 3, "good", { skip: (w, d) => w === 1 && d === 4 });
		expect(
			gym.filter((s) => s.gym).map((s) => of(s, "pull")?.exerciseId),
		).toEqual(["Seated_Cable_Rows", "Wide-Grip_Lat_Pulldown"]);
	});

	for (const effort of ["good", "easy"] as const)
		test(`"${effort}" for nine weeks: the weights rise steadily`, () => {
			const ss = live(user(), 9, effort);
			const thrust = kgOf(ss, MACHINE);
			const press = kgOf(ss, "Leg_Press");
			expect(thrust.length).toBe(9);
			for (const ex of [
				MACHINE,
				"Leg_Press",
				BAR,
				"Seated_Cable_Rows",
				"Wide-Grip_Lat_Pulldown",
				"Leverage_Chest_Press",
			]) {
				const kg = kgOf(ss, ex);
				expect(rising(kg)).toBe(true);
				expect(kg.at(-1)).toBeGreaterThan(kg[0] as number);
			}
			expect(thrust.at(-1)).toBe(effort === "good" ? 35 : 45);
			expect(press.at(-1)).toBe(effort === "good" ? 50 : 60);
			expect(kgOf(ss, BAR).at(-1)).toBe(effort === "good" ? 30 : 32.5);
			// Never another exercise than the two versions have.
			const used = new Set(
				ss
					.filter((s) => s.gym)
					.flatMap((s) => s.ex)
					.map((e) => e.exerciseId),
			);
			expect(used.size).toBe(8);
			// Seven days, or fourteen for one version's own, are no break.
			expect(
				ss
					.flatMap((s) => s.ex)
					.filter((e) => e.slot.endsWith("@gym") && e.reason === "REENTRY")
					.map((e) => e.exerciseId)
					.filter((e) => !/Abductor|Kickback/.test(e)),
			).toEqual([]);
			// The third set of hip thrusts waits until she has worked up to it.
			const sets = ss.filter((s) => s.gym).map((s) => of(s, "glute")?.sets);
			expect(sets.slice(0, 3)).toEqual([2, 2, 2]);
			expect(sets.at(-1)).toBe(3);
			for (let w = 1; w <= 9; w++) {
				const n = gluteSets(ss.filter((s) => s.week === w));
				expect(n).toBeGreaterThanOrEqual(12);
				expect(n).toBeLessThanOrEqual(15);
			}
		});

	test("too hard: less weight, and the deadlift off the bar after one time", () => {
		const ss = live(user(), 8, "hard", { reps: () => 4 });
		for (const ex of [MACHINE, "Leg_Press", DUMBBELLS]) {
			const kg = kgOf(ss, ex);
			expect(rising([...kg].reverse())).toBe(true);
			expect(kg.length).toBeGreaterThanOrEqual(7);
		}
		expect(kgOf(ss, MACHINE).at(-1)).toBeLessThan(20);
		expect(kgOf(ss, BAR)).toEqual([20]);
	});

	test("walks she doesn't log hold no weight back; low energy would", () => {
		const u = user();
		const ss = live(u, 4, "good", { skip: (_w, d) => d !== 4 });
		expect(kgOf(ss, MACHINE).at(-1)).toBeGreaterThan(20);
		// A week with nothing in between is no time away either: the whole session.
		for (const s of ss) expect(s.ex.length).toBeGreaterThanOrEqual(5);
	});

	test("a month away: the same exercise, lighter", () => {
		const u = user();
		live(u, 5, "good");
		const before = strength(u, MON + 5 * 7 * DAY).full.exercises[0];
		const after = strength(u, MON + 10 * 7 * DAY).full.exercises[0];
		expect(after?.exerciseId).toBe(MACHINE);
		expect(after?.reason).toBe("REENTRY");
		expect(after?.loadKg).toBeLessThan(before?.loadKg as number);
	});
});

describe("the day after the gym", () => {
	const strengthOn = (u: RequestUser, now: number, day: number) =>
		today(u, now).queue.filter(
			(q) => q.kind === "strength" && !q.done && !q.dropped && q.day === day,
		);

	test("no strength the day after the plan's gym session", () => {
		const u = user();
		const ss = live(u, 3, "good");
		expect(ss.some((s) => s.day === "Sat")).toBe(false);
		expect(ss.filter((s) => s.week === 1).map((s) => s.day)).toEqual([
			"Tue",
			"Fri",
		]);
	});

	test("nor after a saved workout with the legs in it, and Today offers something else", () => {
		const u = user();
		log(u, GYM, SAVED);
		const next = GYM + DAY;
		expect(strengthOn(u, next, 5)).toEqual([]);
		const h = today(u, next);
		const up = h.queue.find((q) => q.id === h.nextUp);
		expect(up?.kind).not.toBe("strength");
	});

	test("a saved workout for the arms leaves the next day as it is", () => {
		const arms = ["Seated_Cable_Rows", "Leverage_Chest_Press"];
		const legs = user();
		const other = user();
		log(legs, MON, SAVED);
		log(
			other,
			MON,
			[...arms, ...arms].map((ex) => ({ ex, reps: 10, kg: 10 })),
		);
		const tue = MON + DAY;
		expect(strengthOn(legs, tue, 1)).toEqual([]);
		expect(strengthOn(other, tue, 1).length).toBe(1);
	});
});

describe("the first weight comes from what she has lifted", () => {
	test("the same exercise in a saved workout sets it, in both directions", () => {
		const u = user();
		log(u, GYM - 3 * DAY, SAVED);
		const { full } = strength(u, GYM);
		expect(full.exercises.map((e) => e.loadKg)).toEqual([
			25, 45, 22.5, 20, 12.5, 25,
		]);
		expect(full.exercises[0]?.reason).toBe("REPEAT");
	});

	test("never another exercise's, and not from long ago", () => {
		const u = user();
		log(u, GYM - 3 * DAY, [
			{ ex: "Barbell_Hip_Thrust", reps: 10, kg: 50 },
			{ ex: "Barbell_Squat", reps: 10, kg: 50 },
			{ ex: DUMBBELLS, reps: 10, kg: 20 },
		]);
		log(u, GYM - 50 * DAY, [{ ex: "Leg_Press", reps: 10, kg: 90 }]);
		const { full } = strength(u, GYM);
		expect(table(full.exercises).slice(0, 3)).toEqual([
			[MACHINE, 20, 2, 10],
			["Leg_Press", 30, 2, 10],
			[BAR, 20, 2, 10],
		]);
	});

	test("home dumbbells count for the same exercise at the gym, not the other way round", () => {
		const u = user();
		asUser(u, () => setOverride("hinge@gym", DUMBBELLS));
		const ss = live(u, 3, "good");
		const deadlift = (gym: boolean) =>
			ss.filter((s) => s.gym === gym).map((s) => of(s, "hinge")?.loadKg);
		expect(deadlift(true)[0]).toBe(6);
		expect(new Set(deadlift(false))).toEqual(new Set([6]));
	});
});

describe("who the gym is kept light for", () => {
	const cases: [string, Partial<HealthProfile>, Region?][] = [
		["a sore knee", {}, "knee"],
		["a sore back", {}, "back"],
		["light mode", { screen: lightScreen() }],
		[
			"pregnancy",
			{ pregnancy: { status: "pregnant", since: "2026-10-01", due: null } },
		],
		[
			"after a birth",
			{ pregnancy: { status: "postpartum", since: "2026-10-20", due: null } },
		],
		["65+", { ageBand: "65+" }],
	];
	const LIGHTEST: Record<string, number> = {
		[MACHINE]: 10,
		Leg_Press: 15,
		[DUMBBELLS]: 4,
		Seated_Cable_Rows: 7.5,
		Leverage_Chest_Press: 5,
		Thigh_Abductor: 10,
	};
	for (const [name, over, region] of cases)
		test(`${name}: the lightest start`, () => {
			const u = user(over);
			if (region) flag(u, region);
			// At 65+ what she lifts counts; nothing logged, so the lightest.
			if (name !== "65+") log(u, GYM - 3 * DAY, SAVED);
			const { full } = strength(u, GYM);
			const at = full.exercises.filter((e) => e.slot.endsWith("@gym"));
			expect(at.length).toBeGreaterThan(1);
			for (const e of at)
				if (e.loadKg != null)
					expect([e.exerciseId, e.loadKg]).toEqual([
						e.exerciseId,
						LIGHTEST[e.exerciseId] as number,
					]);
		});
});

describe("other gym weeks", () => {
	const names = (ex: PlannedExercise[]) => ex.map((e) => e.exerciseId);

	test("20, 30, 45 and 60 minutes, with and without the focus", () => {
		for (const focus of ["glutes", "whole"] as const)
			for (const canDo of [[...CAN_DO], []])
				for (const minutes of [20, 30, 45, 60] as const) {
					const { full, short } = strength(
						user({ focus, canDo, minutes }),
						GYM,
					);
					const at = full.exercises;
					expect(at.length).toBeGreaterThanOrEqual(4);
					expect(at.length).toBeLessThanOrEqual(8);
					expect(full.minutes).toBeLessThanOrEqual(minutes + 2);
					expect(pattern(at[0] as PlannedExercise)).toBe(
						focus === "glutes" ? "glute" : "squat",
					);
					// One pull and one push in each, and nothing twice.
					for (const p of ["pull", "push"])
						expect(at.filter((e) => pattern(e) === p).length).toBe(1);
					expect(new Set(names(at)).size).toBe(at.length);
					expect(short.exercises.length).toBeLessThanOrEqual(3);
				}
	});

	test("without the focus the extra hip machines stay out", () => {
		const ss = live(user({ focus: "whole", minutes: 60 }), 2, "good");
		const at = ss.filter((s) => s.gym).flatMap((s) => s.ex.map(pattern));
		expect(at).not.toContain("abduct");
		expect(at).not.toContain("legcurl");
	});

	test("two gym days: both versions in one week, never two days in a row", () => {
		const ss = live(
			user({ days: [1, 3, 5], gymDays: [1, 5], canDo: [...CAN_DO] }),
			8,
			"good",
		);
		const week = ss.filter((s) => s.week === 1);
		expect(week.map((s) => [s.day, s.gym])).toEqual([
			["Tue", true],
			["Sat", true],
		]);
		for (const s of week) expect(of(s, "squat")?.exerciseId).toBe("Leg_Press");
		expect(week.map((s) => of(s, "pull")?.exerciseId)).toEqual([
			"Seated_Cable_Rows",
			"Wide-Grip_Lat_Pulldown",
		]);
		for (let w = 1; w <= 8; w++) {
			const n = gluteSets(ss.filter((s) => s.week === w));
			expect(n).toBeGreaterThanOrEqual(10);
			// Seven on the big lifts and one on the small machine per day, at the most.
			expect(n).toBeLessThanOrEqual(16);
		}
	});

	test("the gym sometimes, but no day chosen: every session is for home", () => {
		const u = user({ gymDays: [] });
		const h = today(u, MON);
		expect(h.queue.some((q) => q.gym)).toBe(false);
		for (const s of Object.values(h.sessions))
			for (const e of s.full.exercises) expect(e.slot).not.toContain("@gym");
	});

	test("only the gym session is marked as one, also seen from the day before", () => {
		const u = user();
		const fri = today(u, GYM - DAY);
		const marked = fri.queue.filter((q) => q.gym);
		expect(marked.map((q) => [q.kind, q.day])).toEqual([["strength", 4]]);
		expect(fri.sessions[marked[0]?.id as string]?.full.exercises[0]?.slot).toBe(
			"glute@gym",
		);
	});

	test("a missed week at home leaves the gym session whole", () => {
		const u = user();
		live(u, 1, "good");
		for (const days of [
			[1, 3, 4, 5],
			[1, 3, 4],
		] as const) {
			asUser(u, () =>
				saveGoal(
					{ goal: "health", health: answers({ days: [...days] }) },
					MON + 7 * DAY,
				),
			);
			const { q, full } = strength(u, GYM + 7 * DAY);
			expect([q.day, q.version, q.minutes]).toEqual([4, "full", 30]);
			expect(full.exercises.length).toBeGreaterThanOrEqual(5);
			const h = today(u, GYM + 7 * DAY);
			expect(h.nextUp).toBe(q.id);
			expect(
				h.queue.filter((x) => x.kind === "strength" && !x.dropped).length,
			).toBe(1);
		}
	});

	test("old gym logs load and jump nowhere", () => {
		const u = user();
		const old = (squat: number | null, row: number | null): Done[] => [
			{ ex: "Goblet_Squat", slot: "squat@gym", reps: 12, kg: squat },
			{ ex: "Butt_Lift_Bridge", slot: "glute@gym", reps: 15 },
			{ ex: "Seated_Cable_Rows", slot: "pull@gym", reps: 12, kg: row },
		];
		log(u, GYM - 10 * DAY, old(8, 10));
		log(u, GYM - 3 * DAY, old(8, 10));
		// A bridge without weight is no level: the hip thrust starts on its first weight.
		expect(slotOf(u, GYM, "glute")?.loadKg).toBe(20);
		// The goblet squat was what the plan had then, not her choice.
		expect(slotOf(u, GYM, "squat")).toMatchObject({
			exerciseId: "Leg_Press",
			loadKg: 30,
		});
		// The row was last, so it is the pulldown's turn; the row goes on from its weight.
		const pulldown = "Wide-Grip_Lat_Pulldown";
		expect(slotOf(u, GYM, "pull")?.exerciseId).toBe(pulldown);
		log(u, GYM, [{ ex: pulldown, slot: "pull@gym", reps: 10, kg: 15 }]);
		expect(slotOf(u, GYM + 7 * DAY, "pull")).toMatchObject({
			exerciseId: "Seated_Cable_Rows",
			loadKg: 12.5,
		});
	});

	test("old logs without a weight are no step up from the suggested one", () => {
		const u = user();
		for (const days of [7, 6])
			log(u, GYM - days * DAY, [
				{ ex: "Leg_Press", slot: "squat@gym", reps: 12, effort: "good" },
				{ ex: "Seated_Cable_Rows", slot: "pull@gym", reps: 15, effort: "easy" },
			]);
		expect(slotOf(u, GYM, "squat")).toMatchObject({
			loadKg: 30,
			reason: "FIND_WEIGHT",
		});
		expect(slotOf(u, GYM, "pull")?.loadKg).toBe(15);
	});

	test("a swap she chose stays, with its own weights", () => {
		const u = user();
		asUser(u, () => setOverride("glute@gym", "Barbell_Hip_Thrust"));
		const thrust = live(u, 4, "good")
			.filter((s) => s.gym)
			.map((s) => of(s, "glute"));
		expect(new Set(thrust.map((e) => e?.exerciseId))).toEqual(
			new Set(["Barbell_Hip_Thrust"]),
		);
		expect(rising(thrust.map((e) => e?.loadKg as number))).toBe(true);
	});

	describe("another exercise in the workout", () => {
		/** One gym day with this exercise; `instead`: put in by the user in its place. */
		const day = (u: RequestUser, week: number, ex: string, instead?: string) =>
			log(u, GYM + week * 7 * DAY, [
				{ ex, slot: "squat@gym", reps: 10, kg: 20, effort: "good", instead },
			]);
		const ex = (u: RequestUser, week: number) =>
			slotOf(u, GYM + week * 7 * DAY, "squat")?.exerciseId;

		for (const other of ["Smith_Machine_Squat", "Dumbbell_Step_Ups"])
			test(`once is a busy machine, twice in a row is her choice: ${other}`, () => {
				const u = user();
				day(u, 0, other, "Leg_Press");
				expect(ex(u, 1)).toBe("Leg_Press");
				day(u, 1, other, "Leg_Press");
				expect(ex(u, 2)).toBe(other);
				day(u, 2, other);
				day(u, 3, "Leg_Press", other);
				expect(ex(u, 4)).toBe(other);
				day(u, 4, "Leg_Press", other);
				expect(ex(u, 5)).toBe("Leg_Press");
			});

		test("with the plan's own in between it is never two in a row", () => {
			const u = user();
			day(u, 0, "Smith_Machine_Squat", "Leg_Press");
			day(u, 1, "Leg_Press");
			day(u, 2, "Smith_Machine_Squat", "Leg_Press");
			expect(ex(u, 3)).toBe("Leg_Press");
		});

		test("begun on the one and finished on the other is that day only", () => {
			const u = user();
			for (const week of [0, 1])
				log(u, GYM + week * 7 * DAY, [
					{ ex: "Leg_Press", slot: "squat@gym", reps: 10, kg: 30, sets: 1 },
					{
						ex: "Goblet_Squat",
						slot: "squat@gym",
						reps: 10,
						kg: 10,
						sets: 1,
						instead: "Leg_Press",
					},
				]);
			expect(ex(u, 2)).toBe("Leg_Press");
		});

		test("chosen in the plan it counts at once", () => {
			const u = user();
			asUser(u, () =>
				harderVersion({ slot: "squat@gym", apply: true }, GYM - DAY),
			);
			expect(ex(u, 0)).toBe("Smith_Machine_Squat");
		});
	});

	test("the harder version is never just another exercise", () => {
		const u = user();
		const ask = (p: string, now: number) =>
			asUser(u, () => harderVersion({ slot: `${p}@gym` }, now));
		for (const now of [GYM, GYM + 7 * DAY]) {
			for (const p of ["glute", "pull", "push", "abduct"]) {
				const r = ask(p, now);
				expect([p, r.ok]).toEqual([p, false]);
				expect(
					hasHarder(`${p}@gym`, slotOf(u, now, p)?.exerciseId as string),
				).toBe(false);
			}
			if (now === GYM) live(u, 1, "good");
		}
		expect(ask("squat", GYM)).toMatchObject({ to: "Smith_Machine_Squat" });
		expect(hasHarder("squat@gym", "Leg_Press")).toBe(true);
	});
});

describe("what moves a gym weight, and what doesn't", () => {
	const SLOT: Record<string, string> = {
		[MACHINE]: "glute@gym",
		Leg_Press: "squat@gym",
		[BAR]: "hinge@gym",
	};
	const ROWS = Object.entries(SLOT);
	/** A gym session of the plan: hip thrust, leg press, deadlift. */
	const gymDay = (
		u: RequestUser,
		at: number,
		kg: [number, number, number],
		o: Partial<Done> = {},
	) =>
		log(
			u,
			at,
			ROWS.map(([ex, slot], i) => ({
				ex,
				slot,
				reps: 12,
				kg: kg[i],
				effort: "good",
				...o,
			})),
		);

	test("a saved workout that was too hard gives less weight, not the same", () => {
		const u = user();
		log(u, GYM - 3 * DAY, [
			{ ex: MACHINE, reps: 2, kg: 60, effort: "couldnt_finish" },
			{ ex: "Leg_Press", reps: 5, kg: 30, effort: "hard" },
			{ ex: "Seated_Cable_Rows", reps: 10, kg: 20, effort: "hard" },
			{ ex: "Leverage_Chest_Press", reps: 10, kg: 12.5 },
		]);
		expect(slotOf(u, GYM, "glute")).toMatchObject({
			loadKg: 45,
			reason: "LESS_LOAD",
		});
		expect(slotOf(u, GYM, "squat")).toMatchObject({
			loadKg: 20,
			reason: "LESS_LOAD",
		});
		// Hard, but all the reps: that is her weight.
		expect(slotOf(u, GYM, "pull")?.loadKg).toBe(20);
	});

	test("a lighter workout at home doesn't pull the gym weight down; a heavier one lifts it", () => {
		const deadlift = (reps: number, kg: number, effort = "good") => {
			const u = user({ canDo: [] });
			log(u, GYM, [{ ex: DUMBBELLS, slot: "hinge@gym", reps: 10, kg: 16 }]);
			log(u, GYM + 4 * DAY, [{ ex: DUMBBELLS, reps, kg, effort }]);
			return slotOf(u, GYM + 7 * DAY, "hinge")?.loadKg;
		};
		expect(deadlift(12, 5)).toBe(16);
		expect(deadlift(10, 20)).toBe(20);
		// Too heavy at more than the plan's weight says nothing; at that weight it does.
		expect(deadlift(3, 24, "couldnt_finish")).toBe(16);
		expect(deadlift(3, 16, "couldnt_finish")).toBe(14);
	});

	test("away: two missed gym days keep the weight, longer is lighter, twelve weeks start over", () => {
		const thrust = (days: number, over: Partial<HealthProfile> = {}) => {
			const u = user(over);
			for (let w = 0; w < 4; w++) gymDay(u, GYM + w * 7 * DAY, [60, 100, 40]);
			const e = slotOf(u, GYM + (21 + days) * DAY, "glute");
			return [e?.loadKg, e?.reason];
		};
		expect(thrust(7)).toEqual([65, "ADD_LOAD"]);
		expect(thrust(21)).toEqual([60, "REENTRY"]);
		expect(thrust(42)).toEqual([45, "REENTRY"]);
		for (const weeks of [12, 26, 52])
			expect(thrust(weeks * 7)).toEqual([20, "REENTRY"]);
	});

	test("away and then a light plan: the first weight again", () => {
		const back = GYM + 36 * 7 * DAY;
		const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
		for (const [weeks, over] of [
			[
				36,
				{
					pregnancy: {
						status: "postpartum" as const,
						since: iso(back - 42 * DAY),
						due: null,
					},
				},
			],
			[7, { screen: lightScreen() }],
		] as const) {
			const u = user(over);
			const last = back - weeks * 7 * DAY;
			gymDay(u, last - 7 * DAY, [60, 100, 40]);
			gymDay(u, last, [60, 100, 40]);
			expect(slotOf(u, back, "squat")?.loadKg).toBe(15);
		}
	});

	test("two missed gym days never give a higher weight, whatever the hour or a day early", () => {
		for (const off of [21 * DAY - 3_600_000, 21 * DAY + 3_600_000]) {
			const u = user();
			gymDay(u, GYM, [40, 60, 40]);
			// Home goes on in between, so only the gym was away.
			log(u, GYM + 18 * DAY, [
				{ ex: "Goblet_Squat", slot: "squat@db", reps: 10, kg: 6 },
			]);
			expect(slotOf(u, GYM + off, "glute")).toMatchObject({
				loadKg: 40,
				reason: "REENTRY",
			});
		}
		const early = user({ days: [1, 3, 5], gymDays: [3] });
		gymDay(early, GYM, [40, 60, 40]);
		log(early, GYM + 15 * DAY, [
			{ ex: "Goblet_Squat", slot: "squat@db", reps: 10, kg: 6 },
		]);
		expect(slotOf(early, GYM + 20 * DAY, "glute")?.loadKg).toBe(40);
	});

	test("pain anywhere: no heavier weight and no third set, also on the other lifts", () => {
		const next = (region?: Region) => {
			const u = user();
			for (let w = 0; w < 3; w++) gymDay(u, GYM + w * 7 * DAY, [40, 60, 40]);
			if (region) flag(u, region);
			return strength(u, GYM + 21 * DAY).full.exercises;
		};
		const at = (ex: PlannedExercise[], p: string) =>
			ex.find((e) => pattern(e) === p);
		expect(at(next(), "hinge")?.loadKg).toBe(42.5);
		expect(at(next(), "glute")).toMatchObject({ loadKg: 45, sets: 3 });
		for (const region of ["knee", "shoulder", "wrist"] as const) {
			const ex = next(region);
			expect(at(ex, "hinge")).toMatchObject({
				exerciseId: DUMBBELLS,
				loadKg: 4,
			});
			if (region !== "knee")
				expect(at(ex, "squat")).toMatchObject({ loadKg: 60, reason: "HOLD" });
			for (const e of ex) {
				expect(e.sets).toBeLessThanOrEqual(2);
				expect(e.reason).not.toBe("ADD_LOAD");
			}
		}
	});

	test("the third set waits for a last time that went well", () => {
		const sets = (effort: string) => {
			const u = user();
			for (let w = 0; w < 3; w++) gymDay(u, GYM + w * 7 * DAY, [40, 60, 40]);
			gymDay(u, GYM + 21 * DAY, [40, 60, 40], { effort });
			return slotOf(u, GYM + 28 * DAY, "glute")?.sets;
		};
		expect(sets("good")).toBe(3);
		expect(sets("easy")).toBe(3);
		expect(sets("hard")).toBe(2);
		expect(sets("couldnt_finish")).toBe(2);
	});
});

describe("the deadlift with the barbell", () => {
	const week = (n: number) => GYM + n * 7 * DAY;
	/** A gym day's deadlift in the plan; the bar at 20 kg unless said otherwise. */
	const day = (u: RequestUser, w: number, o: Partial<Done> = {}) =>
		log(u, week(w), [
			{ ex: BAR, slot: "hinge@gym", reps: 10, kg: 20, effort: "good", ...o },
		]);
	const next = (u: RequestUser, w: number) => slotOf(u, week(w), "hinge");
	const FAILED = { reps: 3, effort: "couldnt_finish" };

	test("with the tick it is the empty bar, else dumbbells", () => {
		expect(next(user({ canDo: ["hinge"] }), 0)).toMatchObject({
			exerciseId: BAR,
			loadKg: 20,
			reason: "EMPTY_BAR",
		});
		const others = CAN_DO.filter((c) => c !== "hinge");
		expect(next(user({ canDo: others }), 0)?.exerciseId).toBe(DUMBBELLS);
	});

	const since = (status: "pregnant" | "postpartum", date: string) => ({
		pregnancy: { status, since: date, due: null },
	});
	const careful: [string, Partial<HealthProfile>, Region?][] = [
		["65+", { ageBand: "65+" }],
		["light mode", { screen: lightScreen() }],
		["pregnancy", since("pregnant", "2026-10-01")],
		["after a birth", since("postpartum", "2026-10-20")],
		[
			"a joint named in the screen",
			{
				screen: { ...defaultHealthProfile(MON).screen, regions: ["shoulder"] },
			},
		],
		...(["knee", "back", "wrist"] as const).map(
			(r): [string, Partial<HealthProfile>, Region] => [`a sore ${r}`, {}, r],
		),
	];
	for (const [name, over, region] of careful)
		test(`${name}: dumbbells, also after weeks with the bar`, () => {
			for (const before of [0, 3]) {
				const u = user(over);
				for (let w = 0; w < before; w++) day(u, w - 4);
				if (region) flag(u, region);
				const { full, short } = strength(u, GYM);
				for (const e of [...full.exercises, ...short.exercises])
					expect(e.exerciseId).not.toBe(BAR);
			}
		});

	test("asked for without the tick it is theirs, but not with pain", () => {
		const u = user({ canDo: [] });
		asUser(u, () =>
			harderVersion({ slot: "hinge@gym", apply: true }, GYM - DAY),
		);
		expect(next(u, 0)?.exerciseId).toBe(BAR);
		flag(u, "wrist");
		expect(next(u, 0)?.exerciseId).toBe(DUMBBELLS);
	});

	test("the pain is gone: back on the bar at the weight they had", () => {
		const u = user();
		day(u, 0, { kg: 30 });
		flag(u, "wrist");
		for (const w of [1, 2]) {
			expect(next(u, w)?.exerciseId).toBe(DUMBBELLS);
			day(u, w, { ex: DUMBBELLS, kg: 4 });
		}
		db.delete(painFlags).where(eq(painFlags.userId, u.id)).run();
		expect(next(u, 3)).toMatchObject({ exerciseId: BAR, loadKg: 30 });
	});

	test("the empty bar too heavy: dumbbells next, and it says why", () => {
		const u = user();
		day(u, 0, FAILED);
		expect(next(u, 1)).toMatchObject({
			exerciseId: DUMBBELLS,
			loadKg: 8,
			reason: "BAR_TOO_HEAVY",
		});
		// The same dumbbells at home since give the weight, and the reason stays.
		log(u, week(0) + 4 * DAY, [
			{ ex: DUMBBELLS, slot: "hinge@db", reps: 12, kg: 6 },
		]);
		expect(next(u, 1)).toMatchObject({ loadKg: 6, reason: "BAR_TOO_HEAVY" });
		day(u, 1, { ex: DUMBBELLS, kg: 6 });
		expect(next(u, 2)).toMatchObject({
			exerciseId: DUMBBELLS,
			reason: "MORE_REPS",
		});
		// Above the empty bar it is only less weight.
		const more = user();
		day(more, 0, { ...FAILED, kg: 30 });
		expect(next(more, 1)).toMatchObject({
			exerciseId: BAR,
			reason: "LESS_LOAD",
		});
	});

	test("back when the dumbbells have clearly grown to it, and not before", () => {
		const u = user();
		const dumbbells = (w: number, kg: number, o: Partial<Done> = {}) =>
			day(u, w, { ex: DUMBBELLS, kg, reps: 12, ...o });
		day(u, 0, FAILED);
		dumbbells(1, 10);
		dumbbells(2, 12, { effort: "hard" });
		expect(next(u, 3)?.exerciseId).toBe(DUMBBELLS);
		dumbbells(3, 12);
		expect(next(u, 4)).toMatchObject({
			exerciseId: BAR,
			loadKg: 20,
			reason: "NEXT_VARIATION",
		});
		// Still too heavy: now it takes clearly more than those 12.
		day(u, 4, FAILED);
		dumbbells(5, 14);
		expect(next(u, 6)?.exerciseId).toBe(DUMBBELLS);
		dumbbells(6, 16);
		expect(next(u, 7)?.exerciseId).toBe(BAR);
	});

	test("back by choice: the harder version at once, or put in twice in a row", () => {
		const u = user();
		day(u, 0, FAILED);
		asUser(u, () =>
			harderVersion({ slot: "hinge@gym", apply: true }, week(0) + 2 * DAY),
		);
		expect(asUser(u, overrides)["hinge@gym"]).toBeUndefined();
		expect(next(u, 1)?.exerciseId).toBe(BAR);
		// And the way out is still there.
		day(u, 1, FAILED);
		expect(next(u, 2)?.exerciseId).toBe(DUMBBELLS);
		day(u, 2, { instead: DUMBBELLS });
		expect(next(u, 3)?.exerciseId).toBe(DUMBBELLS);
		day(u, 3, { instead: DUMBBELLS });
		expect(next(u, 4)?.exerciseId).toBe(BAR);
	});

	test("dumbbells put in twice in a row are a choice, however much they grow", () => {
		const u = user();
		const swap = { ex: DUMBBELLS, kg: 10, instead: BAR };
		day(u, 0, swap);
		expect(next(u, 1)?.exerciseId).toBe(BAR);
		day(u, 1, swap);
		expect(next(u, 2)?.exerciseId).toBe(DUMBBELLS);
		day(u, 2, { ex: DUMBBELLS, kg: 20, reps: 12 });
		expect(next(u, 3)?.exerciseId).toBe(DUMBBELLS);
	});

	const light = (
		u: RequestUser,
		w: number,
		kg: number,
		o: Partial<Done> = {},
	) => day(u, w, { ex: DUMBBELLS, kg, ...o });
	const bar = (u: RequestUser, w: number, kg: number, reps: number) =>
		log(u, week(w), [{ ex: BAR, reps, kg }]);

	test("too heavy in a saved workout is remembered for as long as it takes", () => {
		const u = user();
		bar(u, 0, 20, 3);
		for (let w = 1; w <= 12; w++) {
			expect(next(u, w)?.exerciseId).toBe(DUMBBELLS);
			light(u, w, 8, { reps: 8, effort: "hard" });
		}
		// The weight of an old one still isn't used.
		const old = user();
		bar(old, -8, 40, 10);
		log(old, week(-1), [{ ex: "Leg_Press", reps: 10, kg: 30 }]);
		expect(next(old, 0)?.loadKg).toBe(20);
	});

	test("the dumbbells after a bar that was too heavy are lighter than it", () => {
		for (const [kg, hand] of [
			[20, 8],
			[15, 6],
			[10, 4],
		] as const)
			for (const saved of [true, false]) {
				const u = user();
				if (saved) bar(u, 0, kg, 3);
				else day(u, 0, { ...FAILED, kg });
				expect(next(u, 1)).toMatchObject({
					exerciseId: DUMBBELLS,
					loadKg: hand,
					reason: "BAR_TOO_HEAVY",
				});
			}
		// Also when heavier dumbbells were fine before, and the lightest bar counts.
		const u = user();
		log(u, week(-1), [{ ex: DUMBBELLS, reps: 10, kg: 12 }]);
		bar(u, 0, 10, 3);
		bar(u, 1, 20, 3);
		expect(next(u, 2)?.loadKg).toBe(4);
	});

	test("the text says the bar, whatever it weighed, and that dumbbells are per hand", () => {
		const [e, s] = [en, sv].map((t) => t.health.progress.BAR_TOO_HEAVY);
		expect(e).toContain("per hand");
		expect(s).toContain("per hand");
		expect(e).not.toContain("empty");
		expect(s).not.toContain("tomma");
	});

	/** New answers from this week on. */
	const answer = (u: RequestUser, w: number, over: Partial<HealthProfile>) =>
		asUser(u, () =>
			saveGoal({ goal: "health", health: answers(over) }, week(w) - 3 * DAY),
		);
	for (const [name, over] of [
		["light mode", { screen: lightScreen() }],
		["the time after a birth", since("postpartum", "2026-11-20")],
	] as [string, Partial<HealthProfile>][])
		test(`${name} is over: on with the light dumbbells until they have grown`, () => {
			for (const before of [false, true]) {
				const u = user(over);
				if (before) day(u, -12, { kg: 30 });
				for (const w of [0, 1, 2]) light(u, w, 4);
				answer(u, 3, {});
				expect(next(u, 3)).toMatchObject({ exerciseId: DUMBBELLS });
				expect(next(u, 3)?.loadKg).toBeLessThanOrEqual(6);
				let w = 3;
				for (; w < 30 && next(u, w)?.exerciseId === DUMBBELLS; w++) {
					const e = next(u, w) as PlannedExercise;
					light(u, w, e.loadKg as number, { reps: e.target });
				}
				expect(w).toBeGreaterThan(6);
				expect(next(u, w)).toMatchObject({
					exerciseId: BAR,
					loadKg: 20,
					reason: "NEXT_VARIATION",
				});
			}
			// Or at once, when they ask for it.
			const u = user(over);
			light(u, 0, 4);
			answer(u, 1, {});
			asUser(u, () =>
				harderVersion({ slot: "hinge@gym", apply: true }, week(1) - DAY),
			);
			expect(next(u, 1)?.exerciseId).toBe(BAR);
		});

	test("a long pain is over: on with the light dumbbells", () => {
		const u = user();
		day(u, 0, { kg: 30 });
		for (let w = 1; w <= 5; w++) light(u, w, 4);
		// Five weeks is a short break, seven isn't.
		expect(next(u, 5)).toMatchObject({ exerciseId: BAR });
		light(u, 6, 4);
		expect(next(u, 7)?.exerciseId).toBe(DUMBBELLS);
	});

	test("the plan's dumbbells from before it had the bar: at 8 per hand they hold nobody", () => {
		const after = (...kg: number[]) => {
			const u = user();
			for (const [w, x] of kg.entries()) light(u, w - kg.length, x);
			return next(u, 0)?.exerciseId;
		};
		expect(after(8)).toBe(BAR);
		expect(after(14, 14)).toBe(BAR);
		expect(after(6, 8, 10)).toBe(BAR);
		expect(after(6)).toBe(DUMBBELLS);
		expect(after(4, 4)).toBe(DUMBBELLS);
	});

	test("no harder version is offered while it can't be had, and the answer says why", () => {
		const ask = (u: RequestUser) =>
			asUser(u, () =>
				harderVersion({ slot: "hinge@gym", apply: false }, GYM - DAY),
			);
		const fine = user({ canDo: [] });
		expect(today(fine, GYM).noBarbell).toBe(false);
		expect(hasHarder("hinge@gym", DUMBBELLS)).toBe(true);
		expect(ask(fine)).toMatchObject({ ok: true });
		const sore = user({ canDo: [] });
		flag(sore, "wrist");
		for (const u of [sore, user({ screen: lightScreen() })]) {
			expect(today(u, GYM).noBarbell).toBe(true);
			expect(hasHarder("hinge@gym", DUMBBELLS, true)).toBe(false);
			expect(hasHarder("squat@gym", "Leg_Press", true)).toBe(true);
		}
		const no = ask(sore);
		expect(no.ok).toBe(false);
		expect("message" in no && no.message).toMatch(/hurts|ont/);
	});
});

test("a saved workout without the effort buttons: under 8 reps was too heavy", () => {
	const lifts = [
		[MACHINE, "glute", 30],
		["Leg_Press", "squat", 50],
		["Leverage_Chest_Press", "push", 20],
		["Thigh_Abductor", "abduct", 30],
	] as const;
	const after = (reps: number, effort: string | null = null) => {
		const u = user();
		log(
			u,
			GYM - 7 * DAY,
			lifts.map(([ex, , kg]) => ({ ex, kg, reps, effort })),
		);
		return lifts.map(([, p]) => slotOf(u, GYM, p)?.loadKg as number);
	};
	for (const [n, [, , kg]] of lifts.entries()) {
		expect(after(6)[n]).toBeLessThan(kg);
		expect(after(8)[n]).toBe(kg);
		expect(after(6, "good")[n]).toBe(kg);
	}
});

describe("a rating in reps left counts like the old one per exercise", () => {
	const next = (o: Partial<Done>) => {
		const u = user();
		for (const week of [2, 1])
			log(u, GYM - 7 * week * DAY, [
				{ ex: "Leg_Press", slot: "squat@gym", reps: 12, kg: 50, ...o },
			]);
		const s = slotOf(u, GYM, "squat");
		return [s?.exerciseId, s?.loadKg, s?.target, s?.sets];
	};

	let easy: ReturnType<typeof next>;
	let good: ReturnType<typeof next>;
	let hard: ReturnType<typeof next>;
	beforeAll(() => {
		easy = next({ effort: "easy" });
		good = next({ effort: "good" });
		hard = next({ effort: "hard" });
	});

	test("reps left and RPE", () => {
		expect(new Set([easy, good, hard].map(String)).size).toBe(3);
		expect(next({ rir: [4, 4] })).toEqual(easy);
		expect(next({ rpe: 6 })).toEqual(easy);
		expect(next({ rir: [2.5, 2.5] })).toEqual(good);
		expect(next({ rpe: 8 })).toEqual(good);
		expect(next({ rir: [1, 1] })).toEqual(hard);
		expect(next({ rir: [0, 0] })).toEqual(hard);
		expect(next({ effort: "couldnt_finish" })).toEqual(hard);
	});

	test("the middle set speaks, easy only when all are rated, and sets go before the old answer", () => {
		const three = (o: Partial<Done>) => next({ sets: 3, ...o });
		expect(three({ rir: [3, 2, 1] })).toEqual(three({ effort: "good" }));
		expect(three({ rir: [2, 1, 0] })).toEqual(three({ effort: "hard" }));
		expect(three({ rir: [4, 4, 0] })).toEqual(three({ effort: "good" }));
		expect(next({ rir: [4, null] })).toEqual(good);
		expect(next({ rir: [null, 1] })).toEqual(hard);
		expect(next({ rir: [1, 1], effort: "easy" })).toEqual(hard);
	});

	test("a drop set to failure doesn't make the exercise hard", () => {
		expect(next({ rir: [4, 0], type: "drop" })).toEqual(easy);
	});

	test("a hold's stored rating is ignored", () => {
		const plank = (o: Partial<Done>) => {
			const u = user();
			for (const days of [6, 3])
				log(u, MON - days * DAY, [
					{ ex: "Plank", slot: "core@db", reps: 0, seconds: 60, ...o },
				]);
			const all = Object.values(today(u, MON).sessions);
			const core = all
				.flatMap((x) => x.full?.exercises ?? [])
				.find((e) => e.slot === "core@db");
			if (!core) throw new Error("no core exercise");
			return [core.exerciseId, core.target, core.reason];
		};
		const easy = plank({ effort: "easy" });
		expect(easy).not.toEqual(plank({ effort: "hard" }));
		expect(plank({ effort: "easy", rir: [0, 0] })).toEqual(easy);
	});

	test("outside the plan: too heavy when the reps done and left don't reach eight", () => {
		const after = (o: Partial<Done>) => {
			const u = user();
			log(u, GYM - 7 * DAY, [{ ex: "Leg_Press", reps: 5, kg: 50, ...o }]);
			return slotOf(u, GYM, "squat")?.loadKg as number;
		};
		expect(after({ rir: [2, 2] })).toBeLessThan(50);
		expect(after({ rir: [4, 4] })).toBe(50);
		expect(after({ reps: 6, rpe: 8 })).toBe(50);
		expect(after({ reps: 6, rpe: 9 })).toBeLessThan(50);
		expect(after({ reps: 12, rpe: 9 })).toBe(50);
		// A set without a rating: only its reps are known.
		expect(after({ reps: 6, rir: [3, null] })).toBeLessThan(50);
	});
});

describe("how a movement felt in one workout steers the same one in the others", () => {
	const SAT = MON - 2 * DAY;
	/** The plan's next home exercise for a movement, dumbbells at home. */
	const home = (u: RequestUser, p: string, now = MON) => {
		const e = Object.values(today(u, now).sessions)
			.flatMap((x) => x.full?.exercises ?? [])
			.find((x) => x.slot === `${p}@db`);
		if (!e) throw new Error(`no ${p} at home`);
		return e;
	};
	const press = (u: RequestUser, o: Partial<Done>) =>
		log(u, SAT, [
			{ ex: "Leg_Press", slot: "squat@gym", reps: 10, kg: 30, ...o },
		]);
	/** Goblet squats at home before the gym day, as good as `reps`. */
	const squats = (u: RequestUser, reps: number, times = 1, effort = "good") => {
		for (let n = times; n > 0; n--)
			log(u, SAT - n * 2 * DAY, [
				{ ex: "Goblet_Squat", slot: "squat@db", reps, kg: 6, effort },
			]);
	};
	const level = (e: PlannedExercise) => [e.exerciseId, e.loadKg, e.target];

	test("easy at the gym: a rep more at home, or the next weight when the reps were there", () => {
		const u = user();
		squats(u, 9, 2);
		const before = home(u, "squat");
		press(u, { rir: [4, 4] });
		const after = home(u, "squat");
		expect(level(after)).toEqual([
			"Goblet_Squat",
			6,
			(before.target as number) + 1,
		]);
		expect(after.reason).toBe("EASY_ELSEWHERE");

		const top = user();
		squats(top, 9);
		log(top, SAT - DAY, [
			{ ex: "Goblet_Squat", slot: "squat@db", reps: 15, kg: 6, effort: "good" },
		]);
		const waiting = home(top, "squat");
		expect([waiting.exerciseId, waiting.loadKg]).toEqual(["Goblet_Squat", 6]);
		press(top, { rir: [4, 4] });
		const next = home(top, "squat");
		expect([next.exerciseId, next.loadKg]).not.toEqual(["Goblet_Squat", 6]);
	});

	test("hard at the gym: no step up at home, once", () => {
		const u = user();
		squats(u, 15, 3);
		const up = home(u, "squat");
		expect([up.exerciseId, up.loadKg]).not.toEqual(["Goblet_Squat", 6]);
		press(u, { rpe: 9.5 });
		const kept = home(u, "squat");
		expect([kept.exerciseId, kept.loadKg]).toEqual(["Goblet_Squat", 6]);
		expect(kept.reason).toBe("HARD_ELSEWHERE");
		// Done at home after it: the home ratings decide again.
		log(u, MON, [
			{ ex: "Goblet_Squat", slot: "squat@db", reps: 15, kg: 6, effort: "easy" },
		]);
		const again = home(u, "squat", MON + DAY);
		expect([again.exerciseId, again.loadKg]).not.toEqual(["Goblet_Squat", 6]);
	});

	test("never done at home: hard elsewhere starts with fewer reps, easy changes nothing", () => {
		const start = (o: Partial<Done> | null) => {
			const u = user();
			if (o) press(u, o);
			return home(u, "squat");
		};
		const plain = level(start(null));
		expect(plain).toEqual(["Goblet_Squat", 6, 15]);
		expect(level(start({ rir: [2, 2] }))).toEqual(plain);
		expect(level(start({ rir: [4, 4] }))).toEqual(plain);
		const hard = start({ rir: [0, 0] });
		expect(hard.reason).toBe("HARD_ELSEWHERE");
		expect(level(hard)).toEqual(["Goblet_Squat", 6, 10]);
	});

	/**
	 * Months of one gym day and one at home, all done as planned: per movement at home each new
	 * exercise, weight or tempo with its week.
	 */
	const road = (
		gym: "easy" | "good" | "hard",
		feel: "easy" | "good",
		over: Partial<HealthProfile> = {},
	) => {
		const u = user({ days: [2, 5], gymDays: [5], ...over });
		const at = new Map<string, { week: number; what: string }[]>();
		for (const s of live(u, 24, feel, { gym })) {
			if (s.gym) continue;
			for (const e of s.ex) {
				const list = at.get(e.slot) ?? [];
				const what = [e.exerciseId, e.loadKg, e.tempo].join(" ");
				if (list.at(-1)?.what !== what) list.push({ week: s.week, what });
				at.set(e.slot, list);
			}
		}
		return at;
	};

	test("over months: hard weeks slow home down but never stop it, easy ones never go in circles", () => {
		const [plain, slow, fast] = [
			road("good", "good"),
			road("hard", "good"),
			road("easy", "good"),
		];
		for (const p of ["squat", "glute", "hinge", "push", "pull"]) {
			const of = (r: typeof plain) => r.get(`${p}@db`) ?? [];
			const second = (r: typeof plain) => of(r)[1]?.week ?? Infinity;
			expect(second(fast)).toBeLessThan(second(plain));
			expect(second(slow)).toBeGreaterThan(second(plain));
			expect(second(slow)).toBeLessThan(8);
			for (const r of [plain, slow, fast])
				expect(new Set(of(r).map((x) => x.what)).size).toBe(of(r).length);
		}
		// "Easy" at home says more than a hard gym day.
		expect(road("hard", "easy")).toEqual(road("good", "easy"));
	}, 120_000);

	test("over months with a sore joint: easy gym days don't stop home", () => {
		const sore = {
			screen: {
				...defaultHealthProfile(MON).screen,
				joint: true,
				regions: ["knee"],
			} as HealthProfile["screen"],
		};
		const plain = road("good", "good", sore);
		const easy = road("easy", "good", sore);
		for (const p of ["squat", "glute", "hinge"])
			expect(easy.get(`${p}@db`)?.length ?? 0).toBeGreaterThanOrEqual(
				plain.get(`${p}@db`)?.length ?? 0,
			);
	}, 120_000);

	test("after an easier swap, hard elsewhere stays with what she did last", () => {
		const u = user();
		squats(u, 15, 3);
		log(u, SAT - DAY, [
			{ ex: "Goblet_Squat", slot: "squat@db", reps: 15, kg: 4, effort: "good" },
		]);
		press(u, { rpe: 9.5 });
		const e = home(u, "squat");
		expect([e.exerciseId, e.loadKg]).toEqual(["Goblet_Squat", 4]);
	});

	test("pain anywhere: easy elsewhere changes nothing", () => {
		const plan = (o: Partial<Done>) => {
			const u = user();
			squats(u, 9, 2);
			press(u, o);
			flag(u, "shoulder", "amber");
			return level(home(u, "squat"));
		};
		expect(plan({ rir: [4, 4] })).toEqual(plan({ rir: [2, 2] }));
	});

	test("the harder version she asks for comes, also after an easy gym day", () => {
		const u = user();
		squats(u, 9, 2);
		press(u, { rir: [4, 4] });
		const from = home(u, "squat");
		asUser(u, () => harderVersion({ slot: "squat@db", apply: true }, MON));
		const to = home(u, "squat", MON + 1);
		expect(to.exerciseId).not.toBe(from.exerciseId);
		expect(to.reason).toBe("HARDER");
		// A hard gym day after the request doesn't take it back.
		log(u, MON + DAY, [
			{ ex: "Leg_Press", slot: "squat@gym", reps: 10, kg: 30, rpe: 9.5 },
		]);
		expect(home(u, "squat", MON + 2 * DAY).exerciseId).toBe(to.exerciseId);
	});

	test("a hip thrust of her own steers the hip thrust at home, not the deadlift", () => {
		const plan = (rir: number | null) => {
			const u = user();
			if (rir != null)
				log(u, SAT, [
					{ ex: "Barbell_Hip_Thrust", reps: 10, kg: 30, rir: [rir, rir] },
				]);
			const all = Object.values(today(u, MON).sessions).flatMap(
				(x) => x.full?.exercises ?? [],
			);
			const of = (p: string) => {
				const e = all.find((x) => x.slot === `${p}@db`);
				return e && [...level(e), e.reason];
			};
			return [of("glute"), of("hinge")];
		};
		const [glute, hinge] = plan(null);
		const [after, same] = plan(0);
		expect(glute).toBeDefined();
		expect(after?.[3]).toBe("HARD_ELSEWHERE");
		expect(same).toEqual(hinge);
	});

	test("exercises she adds herself count by their main muscle, an old rating doesn't", () => {
		const u = user();
		squats(u, 15, 3);
		const up = level(home(u, "squat"));
		log(u, SAT, [{ ex: "Leg_Extensions", reps: 12, kg: 20, rir: [1, 1] }]);
		expect(home(u, "squat").reason).toBe("HARD_ELSEWHERE");
		const other = user();
		squats(other, 15, 3);
		log(other, SAT, [
			{ ex: "Machine_Bench_Press", reps: 12, kg: 20, rir: [1, 1] },
		]);
		expect(level(home(other, "squat"))).toEqual(up);
	});

	test("home to the gym: easy adds a rep, hard keeps the next weight a small step", () => {
		const gym = (effort: string, reps: number, feel: string | null) => {
			const u = user();
			log(u, GYM - 7 * DAY, [
				{ ex: "Leg_Press", slot: "squat@gym", reps, kg: 50, effort },
			]);
			if (feel)
				log(u, GYM - 2 * DAY, [
					{
						ex: "Goblet_Squat",
						slot: "squat@db",
						reps: 10,
						kg: 6,
						effort: feel,
					},
				]);
			const s = slotOf(u, GYM, "squat");
			return [s?.loadKg as number, s?.target as number];
		};
		const [kg, reps] = gym("good", 8, null) as [number, number];
		expect(gym("good", 8, "easy")).toEqual([kg, reps + 1]);
		expect(gym("good", 8, "good")).toEqual([kg, reps]);
		const [big] = gym("easy", 12, null) as [number, number];
		const [small] = gym("easy", 12, "hard") as [number, number];
		expect(small).toBeGreaterThan(50);
		expect(small).toBeLessThan(big);
	});

	test("a light leg press of her own doesn't pull the gym weight down", () => {
		const u = user();
		const at = (d: number) => GYM - d * DAY;
		log(u, at(7), [
			{ ex: "Leg_Press", slot: "squat@gym", reps: 12, kg: 50, effort: "easy" },
		]);
		log(u, at(4), [{ ex: "Leg_Press", reps: 12, kg: 30 }]);
		log(u, at(2), [
			{ ex: "Goblet_Squat", slot: "squat@db", reps: 10, kg: 6, effort: "hard" },
		]);
		expect(slotOf(u, GYM, "squat")?.loadKg as number).toBeGreaterThan(50);
	});

	test("kept light: easy elsewhere changes nothing", () => {
		const plan = (o: Partial<Done>) => {
			const u = user({ screen: lightScreen() });
			squats(u, 9, 2);
			press(u, o);
			return level(home(u, "squat"));
		};
		expect(plan({ rir: [4, 4] })).toEqual(plan({ rir: [2, 2] }));
	});
});

describe("whose turn it is", () => {
	const ROW = "Seated_Cable_Rows";
	const PULLDOWN = "Wide-Grip_Lat_Pulldown";
	const pull = (u: RequestUser, at: number, ex: string, instead?: string) =>
		log(u, at, [{ ex, slot: "pull@gym", reps: 10, kg: 15, instead }]);
	const next = (u: RequestUser) => slotOf(u, GYM, "pull")?.exerciseId;

	test("deleting an old gym workout doesn't change it", () => {
		const u = user();
		for (const [n, ex] of [ROW, PULLDOWN, ROW].entries())
			pull(u, GYM - (21 - n * 7) * DAY, ex);
		expect(next(u)).toBe(PULLDOWN);
		db.update(sessions)
			.set({ deletedAt: GYM })
			.where(eq(sessions.startedAt, GYM - 21 * DAY))
			.run();
		expect(next(u)).toBe(PULLDOWN);
	});

	test("a swap keeps it; without a pull the small machine tells", () => {
		const swapped = user();
		pull(swapped, GYM - 14 * DAY, ROW);
		pull(swapped, GYM - 7 * DAY, ROW, PULLDOWN);
		expect(next(swapped)).toBe(ROW);
		const none = user();
		pull(none, GYM - 14 * DAY, PULLDOWN);
		log(none, GYM - 7 * DAY, [
			{ ex: "Thigh_Abductor", slot: "abduct@gym", reps: 12, kg: 20 },
		]);
		expect(next(none)).toBe(PULLDOWN);
		expect(next(user())).toBe(ROW);
	});
});

describe("from before the machines", () => {
	test("what the plan had then holds nobody, and is no weight on the new ones", () => {
		const u = user();
		for (const w of [3, 2, 1])
			log(u, GYM - w * 7 * DAY, [
				{ ex: "Barbell_Hip_Thrust", slot: "glute@gym", reps: 10, kg: 40 },
				{ ex: "Dumbbell_Step_Ups", slot: "lunge@gym", reps: 10, kg: 8 },
				{ ex: DUMBBELLS, slot: "hinge@gym", reps: 10, kg: 14 },
				{ ex: "Incline_Dumbbell_Press", slot: "push@gym", reps: 10, kg: 6 },
			]);
		const { full } = strength(u, GYM);
		for (const [p, ex, kg] of [
			["glute", MACHINE, 20],
			["squat", "Leg_Press", 30],
			["hinge", BAR, 20],
			["push", "Leverage_Chest_Press", 10],
		] as const)
			expect(full.exercises.find((e) => pattern(e) === p)).toMatchObject({
				exerciseId: ex,
				loadKg: kg,
			});
		// Each keeps its own weight for a swap back.
		asUser(u, () => setOverride("glute@gym", "Barbell_Hip_Thrust"));
		expect(slotOf(u, GYM, "glute")?.loadKg).toBeGreaterThanOrEqual(40);
	});

	/** A saved workout with the new plan's lifts, done before the plan had them. */
	const first = (effort: string, reps: number): Done[] =>
		(
			[
				[MACHINE, 20],
				["Leg_Press", 30],
				[BAR, 20],
				["Seated_Cable_Rows", 15],
				["Leverage_Chest_Press", 10],
				["Thigh_Abductor", 20],
			] as const
		).map(([ex, kg]) => ({ ex, kg, reps, effort }));
	const after = (effort: "good" | "easy" | "hard", reps: number) => {
		const u = user({ days: [2, 4, 5, 6], gymDays: [5] });
		log(u, MON + 5 * DAY, first(effort, reps));
		return live(u, 4, effort, {
			from: 1,
			...(effort === "hard" ? { reps: () => reps } : {}),
		}).filter((s) => s.gym);
	};

	test("a saved workout on the first Saturday: the next ones go on from it", () => {
		for (const effort of ["good", "easy"] as const) {
			const gym = after(effort, 10);
			expect(gym.map((s) => s.day)).toEqual(["Sat", "Sat", "Sat", "Sat"]);
			expect(table(gym[0]?.ex ?? []).slice(0, 5)).toEqual([
				[MACHINE, 20, 2, 10],
				["Leg_Press", 30, 2, 10],
				[BAR, 20, 2, 10],
				["Seated_Cable_Rows", 15, 2, 10],
				["Leverage_Chest_Press", 10, 2, 10],
			]);
			for (const ex of [MACHINE, "Leg_Press", BAR]) {
				const kg = kgOf(gym, ex);
				expect(kg.length).toBe(4);
				expect(rising(kg)).toBe(true);
				expect(kg.at(-1)).toBeGreaterThan(kg[0] as number);
			}
		}
		const hard = after("hard", 4);
		expect(
			hard[0]?.ex.slice(0, 3).map((e) => [e.exerciseId, e.loadKg]),
		).toEqual([
			[MACHINE, 15],
			["Leg_Press", 20],
			[DUMBBELLS, 4],
		]);
		expect(kgOf(hard, BAR)).toEqual([]);
	});
});

test("the focus hint promises the same energy from either focus", () => {
	const hint = (t: typeof sv | typeof en) =>
		t.health.onboarding.start.focusHint;
	expect(hint(sv)).toContain("vilket du än väljer");
	expect(hint(en)).toContain("whichever you choose");
});

describe("the reason line", () => {
	test("legs come first only where the session has them first", () => {
		const plan = (...red: Region[]) => {
			const u = user();
			for (const region of red) flag(u, region, "red");
			return strength(u, GYM).full;
		};
		expect(legsLead(plan())).toBe(true);
		const without = plan("knee", "hip", "back");
		expect(without.exercises.some((e) => e.slot.endsWith("@gym"))).toBe(true);
		expect(legsLead(without)).toBe(false);
		expect(legsLead(strength(user(), MON, false).full)).toBe(false);
	});
});

test("a week with the gym on Saturday only", () => {
	const u = user({ days: [2, 4, 5, 6], gymDays: [5] });
	const ss = live(u, 2, "good");
	expect(ss.map((s) => [s.week, s.day, s.gym])).toEqual([
		[1, "Wed", false],
		[1, "Sat", true],
		[2, "Wed", false],
		[2, "Sat", true],
	]);
});
