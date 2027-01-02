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
import { applyHealthDraft, harderVersion } from "./health-drafts.ts";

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
	seconds?: number;
	/** Put in by the user in the workout, in place of this one. */
	instead?: string;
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

const slotOf = (u: RequestUser, now: number, p: string) =>
	strength(u, now).full.exercises.find((e) => pattern(e) === p);
/** The second version's leg exercise, so that the first version is next. */
const stepUps = (u: RequestUser, at: number) =>
	log(u, at, [{ ex: "Dumbbell_Step_Ups", slot: "lunge@gym", reps: 10, kg: 4 }]);
/** No start test ticked: the machines and dumbbells, as before the barbells. */
const unticked = (over: Partial<HealthProfile> = {}) =>
	user({ canDo: [], ...over });
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const INCLINE = "Barbell_Incline_Bench_Press_-_Medium_Grip";
const DUMBBELL_DEADLIFT = "Stiff-Legged_Dumbbell_Deadlift";
const lightScreen = () => {
	const { screen } = defaultHealthProfile(MON);
	return { ...screen, ...packScreen({ chronic: true }, screen) };
};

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
		const { q, full } = strength(user(), GYM);
		expect(q.day).toBe(4);
		expect(table(full.exercises)).toEqual([
			["Barbell_Hip_Thrust", 20, 2, 10],
			["Barbell_Squat", 20, 2, 10],
			["Romanian_Deadlift", 20, 2, 10],
			["Seated_Cable_Rows", 15, 2, 10],
			[BENCH, 20, 2, 10],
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

	test("the two versions take turns; hip thrust and deadlift are in both", () => {
		const gym = live(user(), 4, "good").filter((s) => s.gym);
		expect(gym.map((s) => s.day)).toEqual(["Fri", "Fri", "Fri", "Fri"]);
		const second = [
			"Barbell_Hip_Thrust",
			"Dumbbell_Step_Ups",
			"Romanian_Deadlift",
			"Wide-Grip_Lat_Pulldown",
			"Incline_Dumbbell_Press",
			"One-Legged_Cable_Kickback",
		];
		const first = [
			"Barbell_Hip_Thrust",
			"Barbell_Squat",
			"Romanian_Deadlift",
			"Seated_Cable_Rows",
			BENCH,
		];
		// The small one at the end is there when the minutes allow.
		const main = (s: Trained | undefined) =>
			s?.ex.map((e) => e.exerciseId).slice(0, 5);
		expect(main(gym[0])).toEqual(first);
		expect(main(gym[1])).toEqual(second.slice(0, 5));
		expect(main(gym[2])).toEqual(first);
		expect(main(gym[3])).toEqual(second.slice(0, 5));
		expect(gym[1]?.ex[5]?.exerciseId).toBe(second[5] as string);
	});

	test("a version she missed comes the next time", () => {
		const u = user();
		const gym = live(u, 3, "good", { skip: (w, d) => w === 1 && d === 4 });
		expect(
			gym.filter((s) => s.gym).map((s) => (of(s, "squat") ? 1 : 2)),
		).toEqual([1, 2]);
	});

	for (const effort of ["good", "easy"] as const)
		test(`"${effort}" for nine weeks: the weights rise steadily`, () => {
			const ss = live(unticked(), 9, effort);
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
				// The cable machine's next step is a big one from the lightest start.
				if (!/Pulldown|Rows|Chest_Press/.test(ex))
					expect(kg.at(-1)).toBeGreaterThan(kg[0] as number);
			}
			expect(thrust.at(-1)).toBe(effort === "good" ? 35 : 45);
			expect(press.at(-1)).toBe(effort === "good" ? 20 : 30);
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
		const ss = live(unticked(), 4, "hard", { reps: () => 4 });
		expect(kgOf(ss, "Barbell_Hip_Thrust")).toEqual([20, 20, 20, 20]);
		expect(kgOf(ss, "Leg_Press")).toEqual([15, 10]);
	});

	test("walks she doesn't log hold no weight back; low energy would", () => {
		const u = user();
		const ss = live(u, 4, "good", { skip: (_w, d) => d !== 4 });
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
		const u = unticked();
		log(u, GYM - 3 * DAY, SAVED);
		const { full } = strength(u, GYM);
		expect(full.exercises.map((e) => e.loadKg)).toEqual([
			25, 45, 8, 20, 12.5, 25,
		]);
		expect(full.exercises[0]?.reason).toBe("REPEAT");
	});

	test("never another exercise's, and not from long ago", () => {
		const u = unticked();
		log(u, GYM - 3 * DAY, [
			{ ex: "Barbell_Squat", reps: 10, kg: 50 },
			{ ex: "Romanian_Deadlift", reps: 10, kg: 50 },
		]);
		log(u, GYM - 50 * DAY, [{ ex: "Leg_Press", reps: 10, kg: 90 }]);
		const { full } = strength(u, GYM);
		expect(of({ ex: full.exercises } as Trained, "squat")?.loadKg).toBe(15);
		expect(of({ ex: full.exercises } as Trained, "hinge")?.loadKg).toBe(4);
	});

	test("home dumbbells count for the same exercise at the gym, not the other way round", () => {
		const u = user();
		asUser(u, () => setOverride("hinge@gym", DUMBBELL_DEADLIFT));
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
		expect(of(week[0], "squat")?.exerciseId).toBe("Barbell_Squat");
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
		const u = unticked();
		const old = (squat: number | null, row: number | null): Done[] => [
			{ ex: "Goblet_Squat", slot: "squat@gym", reps: 12, kg: squat },
			{ ex: "Butt_Lift_Bridge", slot: "glute@gym", reps: 15 },
			{ ex: "Seated_Cable_Rows", slot: "pull@gym", reps: 12, kg: row },
		];
		log(u, GYM - 10 * DAY, old(8, 10));
		log(u, GYM - 3 * DAY, old(8, 10));
		// A bridge without weight is no level: the hip thrust starts on its first weight.
		expect(slotOf(u, GYM, "glute")?.loadKg).toBe(20);
		// The goblet squat came before the step-ups, so this is the second version.
		expect(slotOf(u, GYM, "pull")?.exerciseId).toBe("Wide-Grip_Lat_Pulldown");
		stepUps(u, GYM);
		const next = GYM + 7 * DAY;
		expect(slotOf(u, next, "squat")).toMatchObject({
			exerciseId: "Goblet_Squat",
			loadKg: 10,
		});
		expect(slotOf(u, next, "pull")).toMatchObject({
			exerciseId: "Seated_Cable_Rows",
			loadKg: 12.5,
		});
	});

	test("old logs without a weight are no step up from the suggested one", () => {
		const u = unticked();
		log(u, GYM - 7 * DAY, [
			{ ex: "Leg_Press", slot: "squat@gym", reps: 12, effort: "good" },
			{ ex: "Seated_Cable_Rows", slot: "pull@gym", reps: 15, effort: "easy" },
		]);
		stepUps(u, GYM - 6 * DAY);
		expect(slotOf(u, GYM, "squat")).toMatchObject({
			loadKg: 15,
			reason: "FIND_WEIGHT",
		});
		expect(slotOf(u, GYM, "pull")?.loadKg).toBe(7.5);
	});

	test("a swap she chose stays, with its own weights", () => {
		const u = unticked();
		asUser(u, () => setOverride("glute@gym", "stal-hip-thrust-machine"));
		const thrust = live(u, 4, "good")
			.filter((s) => s.gym)
			.map((s) => of(s, "glute"));
		expect(new Set(thrust.map((e) => e?.exerciseId))).toEqual(
			new Set(["stal-hip-thrust-machine"]),
		);
		expect(rising(thrust.map((e) => e?.loadKg as number))).toBe(true);
	});

	describe("another exercise in the workout", () => {
		const squat = (u: RequestUser, week: number, kg: number, ex: string) => {
			log(u, GYM + week * 7 * DAY, [
				{ ex, slot: "squat@gym", reps: 10, kg, effort: "good" },
			]);
			stepUps(u, GYM + (week + 1) * 7 * DAY);
		};
		const ex = (u: RequestUser, week: number) =>
			slotOf(u, GYM + week * 7 * DAY, "squat")?.exerciseId;

		test("once is a busy machine, twice in a row is her choice", () => {
			const u = unticked();
			squat(u, 0, 20, "Smith_Machine_Squat");
			expect(ex(u, 2)).toBe("Leg_Press");
			squat(u, 2, 20, "Smith_Machine_Squat");
			expect(ex(u, 4)).toBe("Smith_Machine_Squat");
			squat(u, 4, 40, "Leg_Press");
			expect(ex(u, 6)).toBe("Smith_Machine_Squat");
			squat(u, 6, 40, "Leg_Press");
			expect(ex(u, 8)).toBe("Leg_Press");
		});

		test("with the plan's own in between it is never two in a row", () => {
			const u = unticked();
			squat(u, 0, 20, "Smith_Machine_Squat");
			squat(u, 2, 30, "Leg_Press");
			squat(u, 4, 20, "Smith_Machine_Squat");
			expect(ex(u, 6)).toBe("Leg_Press");
		});

		test("begun on the one and finished on the other is that day only", () => {
			const u = unticked();
			for (const week of [0, 2]) {
				log(u, GYM + week * 7 * DAY, [
					{ ex: "Leg_Press", slot: "squat@gym", reps: 10, kg: 30, sets: 1 },
					{ ex: "Goblet_Squat", slot: "squat@gym", reps: 10, kg: 10, sets: 1 },
				]);
				stepUps(u, GYM + (week + 1) * 7 * DAY);
			}
			expect(ex(u, 4)).toBe("Leg_Press");
		});

		test("chosen in the plan it counts at once", () => {
			const u = unticked();
			asUser(u, () =>
				harderVersion({ slot: "squat@gym", apply: true }, GYM - DAY),
			);
			expect(ex(u, 0)).toBe("Smith_Machine_Squat");
		});
	});

	test("the harder version is never just another exercise", () => {
		const u = unticked();
		const ask = (p: string, now: number) =>
			asUser(u, () => harderVersion({ slot: `${p}@gym` }, now));
		for (const now of [GYM, GYM + 7 * DAY]) {
			for (const p of ["pull", "push", "abduct"]) {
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
		Barbell_Hip_Thrust: "glute@gym",
		Leg_Press: "squat@gym",
		"Stiff-Legged_Dumbbell_Deadlift": "hinge@gym",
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
		const u = unticked();
		log(u, GYM - 3 * DAY, [
			{ ex: "Barbell_Hip_Thrust", reps: 2, kg: 60, effort: "couldnt_finish" },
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
			const u = unticked();
			gymDay(u, GYM, [40, 60, 16], { reps: 10 });
			log(u, GYM + 4 * DAY, [
				{ ex: "Stiff-Legged_Dumbbell_Deadlift", reps, kg, effort },
			]);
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
			const u = unticked(over);
			for (let w = 0; w < 4; w++) gymDay(u, GYM + w * 7 * DAY, [60, 100, 20]);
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
			const u = unticked(over);
			const last = back - weeks * 7 * DAY;
			gymDay(u, last - 7 * DAY, [60, 100, 20]);
			gymDay(u, last, [60, 100, 20]);
			stepUps(u, last + DAY);
			expect(slotOf(u, back, "squat")?.loadKg).toBe(15);
		}
	});

	test("two missed gym days never give a higher weight, whatever the hour or a day early", () => {
		for (const off of [21 * DAY - 3_600_000, 21 * DAY + 3_600_000]) {
			const u = unticked();
			gymDay(u, GYM, [40, 60, 16]);
			// Home goes on in between, so only the gym was away.
			log(u, GYM + 18 * DAY, [
				{ ex: "Goblet_Squat", slot: "squat@db", reps: 10, kg: 6 },
			]);
			expect(slotOf(u, GYM + off, "glute")).toMatchObject({
				loadKg: 40,
				reason: "REENTRY",
			});
		}
		const early = unticked({ days: [1, 3, 5], gymDays: [3] });
		gymDay(early, GYM, [40, 60, 16]);
		log(early, GYM + 15 * DAY, [
			{ ex: "Goblet_Squat", slot: "squat@db", reps: 10, kg: 6 },
		]);
		expect(slotOf(early, GYM + 20 * DAY, "glute")?.loadKg).toBe(40);
	});

	test("pain anywhere: no heavier weight and no third set, also on the other lifts", () => {
		const next = (region?: Region) => {
			const u = unticked();
			for (let w = 0; w < 3; w++) gymDay(u, GYM + w * 7 * DAY, [40, 60, 16]);
			if (region) flag(u, region);
			return strength(u, GYM + 21 * DAY).full.exercises;
		};
		const at = (ex: PlannedExercise[], p: string) =>
			ex.find((e) => pattern(e) === p);
		expect(at(next(), "hinge")?.loadKg).toBe(18);
		expect(at(next(), "glute")).toMatchObject({ loadKg: 45, sets: 3 });
		for (const region of ["knee", "shoulder", "wrist"] as const) {
			const ex = next(region);
			expect(at(ex, "hinge")).toMatchObject({ loadKg: 16, reason: "HOLD" });
			for (const e of ex) {
				expect(e.sets).toBeLessThanOrEqual(2);
				expect(e.reason).not.toBe("ADD_LOAD");
			}
		}
	});

	test("the third set waits for a last time that went well", () => {
		const sets = (effort: string) => {
			const u = unticked();
			for (let w = 0; w < 3; w++) gymDay(u, GYM + w * 7 * DAY, [40, 60, 16]);
			gymDay(u, GYM + 21 * DAY, [40, 60, 16], { effort });
			return slotOf(u, GYM + 28 * DAY, "glute")?.sets;
		};
		expect(sets("good")).toBe(3);
		expect(sets("easy")).toBe(3);
		expect(sets("hard")).toBe(2);
		expect(sets("couldnt_finish")).toBe(2);
	});
});

describe("the barbell on a gym day", () => {
	const ids = (ex: PlannedExercise[]) => ex.map((e) => e.exerciseId);
	const BARBELLS = ["Barbell_Squat", "Romanian_Deadlift", BENCH, INCLINE];
	const MACHINES = [
		"Barbell_Hip_Thrust",
		"Leg_Press",
		DUMBBELL_DEADLIFT,
		"Seated_Cable_Rows",
		"Leverage_Chest_Press",
	];
	const week = (n: number) => GYM + n * 7 * DAY;
	/** One session of version 1 in the plan, as the slots have it. */
	const version1 = (
		u: RequestUser,
		at: number,
		over: Partial<Record<"squat" | "hinge" | "push", Partial<Done>>> = {},
	) =>
		log(u, at, [
			{ ex: "Barbell_Hip_Thrust", slot: "glute@gym", reps: 10, kg: 20 },
			...(
				[
					["squat", "Barbell_Squat"],
					["hinge", "Romanian_Deadlift"],
					["push", BENCH],
				] as const
			).map(([p, ex]) => ({
				ex,
				slot: `${p}@gym`,
				reps: 10,
				kg: 20,
				effort: "good",
				...over[p],
			})),
		]);
	const FAILED = { reps: 3, effort: "couldnt_finish" };

	test("the first sessions with every tick, 30 and 45 minutes, both versions", () => {
		for (const minutes of [30, 45] as const) {
			const u = user({ minutes });
			const one = strength(u, GYM).full;
			expect(table(one.exercises).slice(0, 6)).toEqual([
				["Barbell_Hip_Thrust", 20, 2, 10],
				["Barbell_Squat", 20, 2, 10],
				["Romanian_Deadlift", 20, 2, 10],
				["Seated_Cable_Rows", 15, 2, 10],
				[BENCH, 20, 2, 10],
				["Thigh_Abductor", 20, 1, 12],
			]);
			expect(one.exercises[1]?.reason).toBe("EMPTY_BAR");
			expect(one.minutes).toBeLessThanOrEqual(minutes + 2);
			live(u, 1, "good");
			const two = strength(u, week(1)).full;
			expect(table(two.exercises).slice(0, 6)).toEqual([
				["Barbell_Hip_Thrust", 20, 2, 12],
				["Dumbbell_Step_Ups", 6, 2, 10],
				["Romanian_Deadlift", 20, 2, 12],
				["Wide-Grip_Lat_Pulldown", 15, 2, 10],
				["Incline_Dumbbell_Press", 4, 2, 10],
				["One-Legged_Cable_Kickback", 5, 1, 12],
			]);
		}
	});

	test("as hard as before: the same sets and the same reps to spare", () => {
		const work = (machines: boolean) => {
			const u = user();
			if (machines)
				asUser(u, () => {
					setOverride("squat@gym", "Leg_Press");
					setOverride("hinge@gym", DUMBBELL_DEADLIFT);
					setOverride("push@gym", "Leverage_Chest_Press");
				});
			const { exercises } = strength(u, GYM).full;
			expect(BARBELLS.includes(exercises[1]?.exerciseId ?? "")).toBe(!machines);
			return exercises.map((e) => [
				e.slot,
				e.sets,
				e.target,
				e.targetRir,
				e.restS,
			]);
		};
		expect(work(false)).toEqual(work(true));
	});

	test("each tick counts for its own lift", () => {
		const at = (canDo: HealthProfile["canDo"]) =>
			ids(strength(user({ canDo }), GYM).full.exercises).slice(0, 5);
		expect(at([])).toEqual(MACHINES);
		expect(at(["squat"])[1]).toBe("Barbell_Squat");
		expect(at(["squat"])[2]).toBe(DUMBBELL_DEADLIFT);
		expect(at(["hinge"])[2]).toBe("Romanian_Deadlift");
		expect(at(["push"])[4]).toBe(BENCH);
	});

	const careful: [string, Partial<HealthProfile>, Region?][] = [
		["65+", { ageBand: "65+" }],
		["light mode", { screen: lightScreen() }],
		[
			"pregnancy",
			{ pregnancy: { status: "pregnant", since: "2026-10-01", due: null } },
		],
		[
			"after a birth",
			{ pregnancy: { status: "postpartum", since: "2026-10-20", due: null } },
		],
		[
			"a joint named in the screen",
			{
				screen: { ...defaultHealthProfile(MON).screen, regions: ["shoulder"] },
			},
		],
		...(["knee", "back", "wrist", "shoulder"] as const).map(
			(r): [string, Partial<HealthProfile>, Region] => [`a sore ${r}`, {}, r],
		),
	];
	for (const [name, over, region] of careful)
		test(`${name}: no barbell but the hip thrust's, also after weeks with it`, () => {
			for (const before of [0, 3]) {
				const u = user(over);
				// Logged while the plan was the whole one.
				for (let w = 0; w < before; w++) {
					version1(u, week(w - 4));
					stepUps(u, week(w - 4) + DAY);
				}
				if (region) flag(u, region);
				if (name === "65+" && before > 0) continue;
				const { full, short } = strength(u, GYM);
				for (const e of [...full.exercises, ...short.exercises])
					expect(BARBELLS).not.toContain(e.exerciseId);
			}
		});

	test("the pain is gone: back on the bar at the weight they had", () => {
		const u = user();
		version1(u, week(0), { squat: { kg: 30 } });
		stepUps(u, week(1));
		flag(u, "wrist");
		expect(slotOf(u, week(2), "squat")?.exerciseId).toBe("Leg_Press");
		db.delete(painFlags).where(eq(painFlags.userId, u.id)).run();
		expect(slotOf(u, week(2), "squat")).toMatchObject({
			exerciseId: "Barbell_Squat",
			loadKg: 30,
		});
	});

	test("the empty bar too heavy: the lighter version next, and it says why", () => {
		for (const [p, light, kg] of [
			["squat", "Leg_Press", 30],
			["hinge", DUMBBELL_DEADLIFT, 8],
			["push", "Leverage_Chest_Press", 10],
		] as const) {
			const u = user();
			version1(u, week(0), { [p]: FAILED });
			stepUps(u, week(0) + DAY);
			expect(slotOf(u, week(1), p)).toMatchObject({
				exerciseId: light,
				loadKg: kg,
				reason: "BAR_TOO_HEAVY",
			});
			// The other lifts stay on theirs.
			for (const q of ["squat", "hinge", "push"])
				if (q !== p)
					expect(BARBELLS).toContain(slotOf(u, week(1), q)?.exerciseId ?? "");
		}
		// Also when they have used the same dumbbells at home since; they give the weight.
		const home = user();
		version1(home, week(0), { hinge: FAILED });
		log(home, week(0) + 4 * DAY, [
			{ ex: DUMBBELL_DEADLIFT, slot: "hinge@db", reps: 12, kg: 6 },
		]);
		expect(slotOf(home, week(1), "hinge")).toMatchObject({
			exerciseId: DUMBBELL_DEADLIFT,
			loadKg: 6,
			reason: "BAR_TOO_HEAVY",
		});
		// Above the empty bar it is only less weight.
		const u = user();
		version1(u, week(0), { squat: { ...FAILED, kg: 30 } });
		stepUps(u, week(0) + DAY);
		expect(slotOf(u, week(1), "squat")).toMatchObject({
			exerciseId: "Barbell_Squat",
			reason: "LESS_LOAD",
		});
	});

	test("too heavy and finished on the lighter one in the same workout", () => {
		const u = user();
		log(u, week(0), [
			{ ex: "Barbell_Squat", slot: "squat@gym", kg: 20, sets: 1, ...FAILED },
			{
				ex: "Leg_Press",
				slot: "squat@gym",
				kg: 35,
				reps: 10,
				effort: "good",
				instead: "Barbell_Squat",
			},
		]);
		stepUps(u, week(0) + DAY);
		expect(slotOf(u, week(1), "squat")).toMatchObject({
			exerciseId: "Leg_Press",
			loadKg: 35,
			reason: "BAR_TOO_HEAVY",
		});
	});

	describe("back to the bar", () => {
		const press = (u: RequestUser, w: number, kg: number, o = {}) => {
			log(u, week(w), [
				{
					ex: "Leg_Press",
					slot: "squat@gym",
					reps: 12,
					kg,
					effort: "good",
					...o,
				},
			]);
			stepUps(u, week(w) + DAY);
		};
		const bar = (u: RequestUser, w: number, o: Partial<Done> = {}) => {
			version1(u, week(w), { squat: o });
			stepUps(u, week(w) + DAY);
		};
		const next = (u: RequestUser, w: number) => slotOf(u, week(w), "squat");

		test("when the leg press has clearly grown to it, and not before", () => {
			const u = user();
			bar(u, 0, FAILED);
			press(u, 1, 45);
			expect(next(u, 2)?.exerciseId).toBe("Leg_Press");
			press(u, 2, 50, { effort: "hard" });
			expect(next(u, 3)?.exerciseId).toBe("Leg_Press");
			press(u, 3, 50);
			expect(next(u, 4)).toMatchObject({
				exerciseId: "Barbell_Squat",
				loadKg: 20,
				reason: "NEXT_VARIATION",
			});
			// Still too heavy: now it takes clearly more than those 50.
			bar(u, 4, FAILED);
			press(u, 5, 55);
			expect(next(u, 6)?.exerciseId).toBe("Leg_Press");
			press(u, 6, 65);
			expect(next(u, 7)?.exerciseId).toBe("Barbell_Squat");
		});

		test("what they pressed before the bar was too heavy is no growth", () => {
			const u = user();
			press(u, 0, 60);
			bar(u, 1, FAILED);
			press(u, 2, 60);
			expect(next(u, 3)?.exerciseId).toBe("Leg_Press");
		});

		test("by choice: asked for it counts at once, done twice in a row too", () => {
			const u = user();
			bar(u, 0, FAILED);
			asUser(u, () =>
				applyHealthDraft(
					{
						kind: "health_swap",
						slot: "squat@gym",
						toExerciseId: "Barbell_Squat",
					},
					week(0) + 2 * DAY,
				),
			);
			expect(next(u, 1)?.exerciseId).toBe("Barbell_Squat");
			// And the way out is still there.
			bar(u, 1, FAILED);
			expect(next(u, 2)?.exerciseId).toBe("Leg_Press");
			bar(u, 2, { instead: "Leg_Press" });
			expect(next(u, 3)?.exerciseId).toBe("Leg_Press");
			bar(u, 3, { instead: "Leg_Press" });
			expect(next(u, 4)?.exerciseId).toBe("Barbell_Squat");
		});

		test("the harder version of the dumbbell deadlift is the bar", () => {
			const u = user();
			version1(u, week(0), { hinge: FAILED });
			asUser(u, () =>
				harderVersion({ slot: "hinge@gym", apply: true }, week(0) + 2 * DAY),
			);
			expect(asUser(u, overrides)["hinge@gym"]).toBeUndefined();
			expect(slotOf(u, week(1), "hinge")?.exerciseId).toBe("Romanian_Deadlift");
		});
	});

	test("the lighter one put in once is that day, twice in a row their choice, and back", () => {
		for (const [p, bar, light] of [
			["squat", "Barbell_Squat", "Leg_Press"],
			["push", BENCH, "Leverage_Chest_Press"],
		] as const) {
			const u = user();
			const swap = (ex: string, instead: string) => ({
				[p]: { ex, instead, kg: 30 },
			});
			/** Version 1, then the plan's own version 2. */
			const both = (w: number, over: Parameters<typeof version1>[2]) => {
				version1(u, week(w), over);
				log(u, week(w) + 2 * DAY, [
					{ ex: "Dumbbell_Step_Ups", slot: "lunge@gym", reps: 10, kg: 6 },
					{ ex: "Incline_Dumbbell_Press", slot: "push@gym", reps: 10, kg: 4 },
				]);
			};
			const is = (w: number) => slotOf(u, week(w), p)?.exerciseId;
			both(0, swap(light, bar));
			expect(is(1)).toBe(bar);
			both(1, swap(light, bar));
			expect(is(2)).toBe(light);
			// Her own choice stays, however much it grows.
			both(2, { [p]: { ex: light, kg: 90, reps: 12 } });
			expect(is(3)).toBe(light);
			both(3, swap(bar, light));
			expect(is(4)).toBe(light);
			both(4, swap(bar, light));
			expect(is(5)).toBe(bar);
		}
	});

	test("the plan's own leg press and dumbbells from before don't hold them there, nor get lost", () => {
		const u = user();
		for (const w of [0, 1, 2]) {
			version1(u, week(w), {
				squat: { ex: "Leg_Press", kg: 60 },
				hinge: { ex: DUMBBELL_DEADLIFT, kg: 12 },
				push: { ex: "Leverage_Chest_Press", kg: 20 },
			});
			stepUps(u, week(w) + DAY);
		}
		for (const [p, bar] of [
			["squat", "Barbell_Squat"],
			["hinge", "Romanian_Deadlift"],
			["push", BENCH],
		] as const)
			expect(slotOf(u, week(3), p)).toMatchObject({
				exerciseId: bar,
				loadKg: 20,
			});
		asUser(u, () => setOverride("squat@gym", "Leg_Press"));
		expect(slotOf(u, week(3), "squat")).toMatchObject({
			exerciseId: "Leg_Press",
			loadKg: 60,
		});
		// The goblet squat an even older plan gave them is no choice either.
		const old = user();
		for (const w of [0, 1])
			log(old, week(w), [
				{ ex: "Goblet_Squat", slot: "squat@gym", reps: 12, kg: 10 },
			]);
		stepUps(old, week(1) + DAY);
		expect(slotOf(old, week(2), "squat")?.exerciseId).toBe("Barbell_Squat");
	});

	test("a saved workout with the barbell: the plan goes on from it", () => {
		const saved = (effort: string | null, reps: number, kg = 20) => {
			const u = user();
			log(
				u,
				GYM - 6 * DAY,
				["Barbell_Squat", "Romanian_Deadlift", BENCH].map((ex) => ({
					ex,
					reps,
					kg,
					effort,
				})),
			);
			return strength(u, GYM).full.exercises;
		};
		const at = (ex: PlannedExercise[]) =>
			[1, 2, 4].map((i) => [ex[i]?.exerciseId, ex[i]?.loadKg]);
		expect(at(saved(null, 10))).toEqual([
			["Barbell_Squat", 20],
			["Romanian_Deadlift", 20],
			[BENCH, 20],
		]);
		expect(at(saved("good", 10, 30)).map(([, kg]) => kg)).toEqual([30, 30, 30]);
		expect(at(saved("couldnt_finish", 3))).toEqual([
			["Leg_Press", 30],
			[DUMBBELL_DEADLIFT, 8],
			["Leverage_Chest_Press", 10],
		]);
	});

	test("the incline press takes the bar once the flat bench is a good bit over it", () => {
		const second = (kg: number, incline?: Partial<Done>) => {
			const u = user();
			version1(u, week(0), { push: { kg, reps: 12 } });
			if (incline) {
				log(u, week(0) + 2 * DAY, [
					{ ex: "Dumbbell_Step_Ups", slot: "lunge@gym", reps: 10, kg: 6 },
					{ ex: INCLINE, slot: "push@gym", reps: 10, kg: 20, ...incline },
				]);
				version1(u, week(1), { push: { kg, reps: 12 } });
				return slotOf(u, week(2), "push");
			}
			return slotOf(u, week(1), "push");
		};
		expect(second(25)?.exerciseId).toBe("Incline_Dumbbell_Press");
		expect(second(27.5)).toMatchObject({ exerciseId: INCLINE, loadKg: 20 });
		expect(second(27.5, FAILED)).toMatchObject({
			exerciseId: "Incline_Dumbbell_Press",
			reason: "BAR_TOO_HEAVY",
		});
	});

	test("the barbell row is the user's to put in, never the plan's", () => {
		const u = user();
		const row = (w: number, o: Partial<Done> = {}) => {
			log(u, week(w), [
				{
					ex: "Bent_Over_Barbell_Row",
					slot: "pull@gym",
					reps: 10,
					kg: 20,
					effort: "good",
					instead: "Seated_Cable_Rows",
					...o,
				},
			]);
			stepUps(u, week(w) + DAY);
		};
		const is = (w: number) => slotOf(u, week(w), "pull")?.exerciseId;
		row(0);
		expect(is(1)).toBe("Seated_Cable_Rows");
		row(1);
		expect(is(2)).toBe("Bent_Over_Barbell_Row");
		row(2, FAILED);
		expect(is(3)).toBe("Seated_Cable_Rows");
	});

	for (const effort of ["good", "easy"] as const)
		test(`"${effort}" for eight weeks: the bar gets heavier, the work stays the same`, () => {
			const gym = live(user(), 8, effort).filter((s) => s.gym);
			expect(gym.length).toBe(8);
			for (const ex of ["Barbell_Squat", "Romanian_Deadlift", BENCH]) {
				const kg = kgOf(gym, ex);
				expect(kg[0]).toBe(20);
				expect(rising(kg)).toBe(true);
				expect(kg.at(-1)).toBeGreaterThan(20);
			}
			expect(kgOf(gym, "Leg_Press")).toEqual([]);
			for (const s of gym) {
				expect(s.minutes).toBeLessThanOrEqual(32);
				expect(s.ex.length).toBeGreaterThanOrEqual(5);
				for (const e of s.ex)
					expect(e.sets).toBeLessThanOrEqual(pattern(e) === "glute" ? 3 : 2);
			}
		});

	test("too hard for eight weeks: off the bar after one time, and not back", () => {
		const gym = live(user(), 8, "hard", { reps: () => 4 }).filter((s) => s.gym);
		for (const ex of ["Barbell_Squat", "Romanian_Deadlift", BENCH])
			expect(kgOf(gym, ex)).toEqual([20]);
		for (const ex of ["Leg_Press", DUMBBELL_DEADLIFT, "Leverage_Chest_Press"]) {
			const kg = kgOf(gym, ex);
			expect(kg.length).toBeGreaterThan(1);
			expect(kg.at(-1)).toBeLessThanOrEqual(kg[0] as number);
		}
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
