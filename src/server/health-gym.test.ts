// Gym days end to end: one gym day a week with the rest at home (the usual case) and two, what
// the first session holds, how the weights rise over weeks of logs, and who starts on the lightest.
import { beforeAll, describe, expect, test } from "bun:test";
import { db } from "#/db/index.ts";
import {
	painFlags,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import {
	CAN_DO,
	defaultHealthProfile,
	type HealthProfile,
	packScreen,
} from "#/engine/health/profile.ts";
import type { PlannedExercise } from "#/engine/health/session.ts";
import type { Region } from "#/engine/red-flags.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { healthToday, logActivity, saveGoal, setOverride } from "./health.ts";

beforeAll(() => ensureExercises(db));

const DAY = 86_400_000;
const MON = Date.parse("2026-11-30T09:00:00Z");
const SAT = MON + 5 * DAY;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Made-up answers: dumbbells 3/5/10 at home, the gym on Saturdays, 30 minutes. */
function answers(over: Partial<HealthProfile> = {}) {
	const { onboardedAt: _o, ...rest } = {
		...defaultHealthProfile(MON),
		equipment: {
			items: ["dumbbells", "mat"] as HealthProfile["equipment"]["items"],
			bands: [],
			dumbbellsKg: [3, 5, 10],
			kettlebellsKg: [],
			gym: "occasionally" as const,
		} as HealthProfile["equipment"],
		days: [2, 4, 5, 6] as HealthProfile["days"],
		gymDays: [5] as HealthProfile["gymDays"],
		minutes: 30 as HealthProfile["minutes"],
		canDo: ["squat", "push", "hinge", "pull"] as HealthProfile["canDo"],
		focus: "glutes" as const,
		activity: {
			days: 2,
			minutes: 20,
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
	seconds?: number;
};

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
						effort,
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

/** A saved workout at the gym: no slots, so nothing says it was the plan's. */
const SAVED: Done[] = [
	{ ex: "Barbell_Hip_Thrust", reps: 10, kg: 25 },
	{ ex: "Leg_Press", reps: 10, kg: 45 },
	{ ex: "Stiff-Legged_Dumbbell_Deadlift", reps: 10, kg: 8 },
	{ ex: "Seated_Cable_Rows", reps: 10, kg: 20 },
	{ ex: "Leverage_Chest_Press", reps: 8, kg: 12.5 },
	{ ex: "Thigh_Abductor", reps: 15, kg: 25, sets: 1 },
];

describe("one gym day a week, the rest at home", () => {
	test("the first gym day: version 1 in straight sets on her first weights", () => {
		const { q, full } = strength(user(), SAT);
		expect(q.day).toBe(5);
		expect(table(full.exercises)).toEqual([
			["Barbell_Hip_Thrust", 20, 2, 10],
			["Leg_Press", 30, 2, 10],
			["Stiff-Legged_Dumbbell_Deadlift", 8, 2, 10],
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
		expect(q.day).toBe(2);
		expect(full.format).toBe("circuit");
		expect(full.rounds).toBe(2);
		expect(full.exercises.map((e) => [e.exerciseId, e.loadKg])).toEqual([
			["stal-dumbbell-hip-thrust", 10],
			["One-Arm_Dumbbell_Row", 10],
			["Goblet_Squat", 10],
			["Dumbbell_Floor_Press", 5],
			["Stiff-Legged_Dumbbell_Deadlift", 10],
			["Dead_Bug", null],
		]);
	});

	test("the two versions take turns; hip thrust and deadlift are in both", () => {
		const gym = live(user(), 4, "good").filter((s) => s.gym);
		expect(gym.map((s) => s.day)).toEqual(["Sat", "Sat", "Sat", "Sat"]);
		const second = [
			"Barbell_Hip_Thrust",
			"Dumbbell_Step_Ups",
			"Stiff-Legged_Dumbbell_Deadlift",
			"Wide-Grip_Lat_Pulldown",
			"Incline_Dumbbell_Press",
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
		const gym = live(u, 3, "good", { skip: (w, d) => w === 1 && d === 5 });
		expect(
			gym.filter((s) => s.gym).map((s) => (of(s, "squat") ? 1 : 2)),
		).toEqual([1, 2]);
	});

	for (const effort of ["good", "easy"] as const)
		test(`"${effort}" for nine weeks: the weights rise steadily`, () => {
			const ss = live(user(), 9, effort);
			const thrust = kgOf(ss, "Barbell_Hip_Thrust");
			const press = kgOf(ss, "Leg_Press");
			expect(thrust.length).toBe(9);
			for (const ex of [
				"Barbell_Hip_Thrust",
				"Leg_Press",
				"Stiff-Legged_Dumbbell_Deadlift",
				"Dumbbell_Step_Ups",
				"Seated_Cable_Rows",
				"Wide-Grip_Lat_Pulldown",
				"Leverage_Chest_Press",
			]) {
				const kg = kgOf(ss, ex);
				expect(rising(kg)).toBe(true);
				expect(kg.at(-1)).toBeGreaterThan(kg[0] as number);
			}
			expect(thrust.at(-1)).toBe(effort === "good" ? 35 : 45);
			expect(press.at(-1)).toBe(effort === "good" ? 40 : 50);
			// Never another exercise than the two versions have.
			const used = new Set(
				ss
					.filter((s) => s.gym)
					.flatMap((s) => s.ex)
					.map((e) => e.exerciseId),
			);
			expect(used.size).toBe(10);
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

	test("too hard: less weight, never below the empty bar", () => {
		const ss = live(user(), 4, "hard", { reps: () => 4 });
		expect(kgOf(ss, "Barbell_Hip_Thrust")).toEqual([20, 20, 20, 20]);
		expect(kgOf(ss, "Leg_Press")).toEqual([30, 20]);
	});

	test("walks she doesn't log hold no weight back; low energy would", () => {
		const u = user();
		const ss = live(u, 4, "good", { skip: (_w, d) => d !== 5 });
		expect(kgOf(ss, "Barbell_Hip_Thrust").at(-1)).toBeGreaterThan(20);
		// A week with nothing in between is no time away either: the whole session.
		for (const s of ss) expect(s.ex.length).toBeGreaterThanOrEqual(5);
	});

	test("a month away: the same exercise, lighter", () => {
		const u = user();
		live(u, 5, "good");
		const before = strength(u, MON + 5 * 7 * DAY).full.exercises[0];
		const after = strength(u, MON + 10 * 7 * DAY).full.exercises[0];
		expect(after?.exerciseId).toBe("Barbell_Hip_Thrust");
		expect(after?.reason).toBe("REENTRY");
		expect(after?.loadKg).toBeLessThan(before?.loadKg as number);
	});
});

describe("the day after the gym", () => {
	const strengthOn = (u: RequestUser, now: number, day: number) =>
		today(u, now).queue.filter(
			(q) => q.kind === "strength" && !q.done && !q.dropped && q.day === day,
		);

	test("no strength on Sunday after the plan's gym session", () => {
		const u = user();
		const ss = live(u, 3, "good");
		expect(ss.some((s) => s.day === "Sun")).toBe(false);
		expect(ss.filter((s) => s.week === 1).map((s) => s.day)).toEqual([
			"Wed",
			"Sat",
		]);
	});

	test("nor after a saved workout with the legs in it, and Today offers something else", () => {
		const u = user();
		log(u, SAT, SAVED);
		const sun = SAT + DAY;
		expect(strengthOn(u, sun, 6)).toEqual([]);
		const h = today(u, sun);
		const next = h.queue.find((q) => q.id === h.nextUp);
		expect(next?.kind).not.toBe("strength");
	});

	test("a saved workout for the arms leaves the next day as it is", () => {
		const arms = ["Seated_Cable_Rows", "Leverage_Chest_Press"];
		const legs = user();
		const other = user();
		const tue = MON + DAY;
		log(legs, tue, SAVED);
		log(
			other,
			tue,
			[...arms, ...arms].map((ex) => ({ ex, reps: 10, kg: 10 })),
		);
		const wed = tue + DAY;
		expect(strengthOn(legs, wed, 2)).toEqual([]);
		expect(strengthOn(other, wed, 2).length).toBe(1);
	});
});

describe("the first weight comes from what she has lifted", () => {
	test("the same exercise in a saved workout sets it, in both directions", () => {
		const u = user();
		log(u, SAT - 3 * DAY, SAVED);
		const { full } = strength(u, SAT);
		expect(full.exercises.map((e) => e.loadKg)).toEqual([
			25, 45, 8, 20, 12.5, 25,
		]);
		expect(full.exercises[0]?.reason).toBe("REPEAT");
	});

	test("never another exercise's, and not from long ago", () => {
		const u = user();
		log(u, SAT - 3 * DAY, [
			{ ex: "Barbell_Squat", reps: 10, kg: 50 },
			{ ex: "Romanian_Deadlift", reps: 10, kg: 50 },
		]);
		log(u, SAT - 50 * DAY, [{ ex: "Leg_Press", reps: 10, kg: 90 }]);
		const { full } = strength(u, SAT);
		expect(of({ ex: full.exercises } as Trained, "squat")?.loadKg).toBe(30);
		expect(of({ ex: full.exercises } as Trained, "hinge")?.loadKg).toBe(8);
	});

	test("home dumbbells count for the same exercise at the gym, not the other way round", () => {
		const ss = live(user(), 3, "good");
		const deadlift = (gym: boolean) =>
			ss.filter((s) => s.gym === gym).map((s) => of(s, "hinge")?.loadKg);
		expect(deadlift(true)[0]).toBe(10);
		expect(new Set(deadlift(false))).toEqual(new Set([10]));
	});
});

describe("who the gym is kept light for", () => {
	const screen = defaultHealthProfile(MON).screen;
	const cases: [string, Partial<HealthProfile>, Region?][] = [
		["a sore knee", {}, "knee"],
		["a sore back", {}, "back"],
		[
			"light mode",
			{ screen: { ...screen, ...packScreen({ chronic: true }, screen) } },
		],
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
		Barbell_Hip_Thrust: 20,
		"stal-hip-thrust-machine": 10,
		Leg_Press: 15,
		"Stiff-Legged_Dumbbell_Deadlift": 4,
		Seated_Cable_Rows: 7.5,
		Leverage_Chest_Press: 5,
		Thigh_Abductor: 10,
		Dumbbell_Step_Ups: 4,
	};
	for (const [name, over, region] of cases)
		test(`${name}: the lightest start`, () => {
			const u = user(over);
			if (region) flag(u, region);
			// At 65+ what she lifts counts; nothing logged, so the lightest.
			if (name !== "65+") log(u, SAT - 3 * DAY, SAVED);
			const { full } = strength(u, SAT);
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
						SAT,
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
		expect(of(week[0], "squat")?.exerciseId).toBe("Leg_Press");
		expect(of(week[1], "lunge")?.exerciseId).toBe("Dumbbell_Step_Ups");
		for (let w = 1; w <= 8; w++) {
			const n = gluteSets(ss.filter((s) => s.week === w));
			expect(n).toBeGreaterThanOrEqual(10);
			expect(n).toBeLessThanOrEqual(15);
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
		const fri = today(u, SAT - DAY);
		const marked = fri.queue.filter((q) => q.gym);
		expect(marked.map((q) => [q.kind, q.day])).toEqual([["strength", 5]]);
		expect(fri.sessions[marked[0]?.id as string]?.full.exercises[0]?.slot).toBe(
			"glute@gym",
		);
	});

	test("a missed week at home leaves the gym session whole", () => {
		const u = user();
		live(u, 1, "good");
		for (const days of [
			[2, 4, 5, 6],
			[2, 4, 5],
		] as const) {
			asUser(u, () =>
				saveGoal(
					{ goal: "health", health: answers({ days: [...days] }) },
					MON + 7 * DAY,
				),
			);
			const { q, full } = strength(u, SAT + 7 * DAY);
			expect([q.day, q.version, q.minutes]).toEqual([5, "full", 30]);
			expect(full.exercises.length).toBeGreaterThanOrEqual(5);
			const h = today(u, SAT + 7 * DAY);
			expect(h.nextUp).toBe(q.id);
			expect(
				h.queue.filter((x) => x.kind === "strength" && !x.dropped).length,
			).toBe(1);
		}
	});

	test("old gym logs load and jump nowhere", () => {
		const u = user();
		log(u, SAT - 4 * DAY, [
			{
				ex: "Goblet_Squat",
				slot: "squat@gym",
				reps: 15,
				kg: 8,
				effort: "good",
			},
			{ ex: "Butt_Lift_Bridge", slot: "glute@gym", reps: 15, effort: "good" },
			{
				ex: "Seated_Cable_Rows",
				slot: "pull@gym",
				reps: 12,
				kg: 10,
				effort: "good",
			},
		]);
		const ctx = asUser(u, () => healthToday(SAT));
		expect(ctx).not.toBeNull();
		// A bridge without weight is no level: the hip thrust starts on its first weight.
		const { full } = strength(u, SAT);
		expect(of({ ex: full.exercises } as Trained, "glute")?.loadKg).toBe(20);
		// The goblet squat came before the step-ups, so this is the second version.
		expect(of({ ex: full.exercises } as Trained, "pull")?.exerciseId).toBe(
			"Wide-Grip_Lat_Pulldown",
		);
		log(u, SAT, [
			{ ex: "Dumbbell_Step_Ups", slot: "lunge@gym", reps: 10, kg: 4 },
		]);
		const first = strength(u, SAT + 7 * DAY).full.exercises;
		const by = (p: string) => of({ ex: first } as Trained, p);
		expect(by("squat")).toMatchObject({
			exerciseId: "Goblet_Squat",
			loadKg: 10,
		});
		expect(by("pull")).toMatchObject({
			exerciseId: "Seated_Cable_Rows",
			loadKg: 12.5,
		});
	});

	test("a swap she chose stays, with its own weights", () => {
		const u = user();
		asUser(u, () => setOverride("glute@gym", "stal-hip-thrust-machine"));
		const thrust = live(u, 4, "good")
			.filter((s) => s.gym)
			.map((s) => of(s, "glute"));
		expect(new Set(thrust.map((e) => e?.exerciseId))).toEqual(
			new Set(["stal-hip-thrust-machine"]),
		);
		expect(rising(thrust.map((e) => e?.loadKg as number))).toBe(true);
	});

	test("another exercise she logs in the slot is her choice until she goes back", () => {
		const u = user();
		const squat = (kg: number, ex: string, at: number) =>
			log(u, at, [{ ex, slot: "squat@gym", reps: 10, kg, effort: "good" }]);
		const lunge = (at: number) =>
			log(u, at, [
				{ ex: "Dumbbell_Step_Ups", slot: "lunge@gym", reps: 10, kg: 4 },
			]);
		squat(20, "Smith_Machine_Squat", SAT);
		lunge(SAT + 7 * DAY);
		const at = (now: number) =>
			of({ ex: strength(u, now).full.exercises } as Trained, "squat");
		expect(at(SAT + 14 * DAY)?.exerciseId).toBe("Smith_Machine_Squat");
		squat(40, "Leg_Press", SAT + 14 * DAY);
		lunge(SAT + 21 * DAY);
		expect(at(SAT + 28 * DAY)).toMatchObject({
			exerciseId: "Leg_Press",
			loadKg: 40,
		});
	});
});
