// The start test and the "Legs and glutes first" choice end to end: answers saved, what Today
// then plans, and who it must not touch (light, pregnancy, after a birth, pain, 65+).
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	painFlags,
	planWeeks,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { ladderFor } from "#/engine/health/ladders.ts";
import {
	CAN_DO,
	defaultHealthProfile,
	type HealthProfile,
	packScreen,
} from "#/engine/health/profile.ts";
import type { Region } from "#/engine/red-flags.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { goalOf, healthToday, saveGoal } from "./health.ts";

beforeAll(() => ensureExercises(db));

const MON = Date.parse("2026-11-30T08:00:00Z");
const DAY = 86_400_000;

/** Made-up answers: not active, no strength habit, dumbbells 3/5/10, bands and a mat. */
function answers(over: Partial<HealthProfile> = {}) {
	const { onboardedAt: _o, ...rest } = {
		...defaultHealthProfile(MON),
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
		} as HealthProfile["equipment"],
		days: [0, 1, 2, 3, 4] as HealthProfile["days"],
		gymDays: [] as HealthProfile["gymDays"],
		minutes: 30 as const,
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

const save = (u: RequestUser, over: Partial<HealthProfile> = {}, now = MON) =>
	asUser(u, () => saveGoal({ goal: "health", health: answers(over) }, now));

/** Her two strength sessions as slot pattern → exercise, sets, reps/seconds, kg. */
function plan(u: RequestUser, now = MON) {
	const s = asUser(u, () => healthToday(now))?.sessions ?? {};
	const of = (key: string) =>
		(s[key]?.full.exercises ?? []).map((e) => ({
			p: e.slot.split("@")[0] ?? "",
			ex: e.exerciseId,
			sets: e.sets,
			target: e.target,
			kg: e.loadKg,
		}));
	return { a: of("S-A"), b: of("S-B"), c: of("S-C") };
}

/** Every pattern's exercise over the week. */
function exercises(u: RequestUser, now = MON) {
	const { a, b } = plan(u, now);
	return Object.fromEntries([...b, ...a].map((e) => [e.p, e.ex]));
}

function user(over: Partial<HealthProfile> = {}) {
	const u = createTestUser();
	save(u, over);
	return u;
}

function log(
	u: RequestUser,
	at: number,
	list: {
		slot: string;
		ex: string;
		reps: number;
		kg?: number;
		effort?: string;
		sets?: number;
	}[],
) {
	const sid = crypto.randomUUID();
	const base = { userId: u.id, updatedAt: at };
	db.insert(sessions)
		.values({
			...base,
			id: sid,
			title: "S",
			startedAt: at,
			endedAt: at + 20 * 60_000,
			tz: "Europe/Stockholm",
			planItem: null,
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
				slot: e.slot,
				effort: e.effort ?? "good",
			})
			.run();
		for (let n = 0; n < (e.sets ?? 1); n++)
			db.insert(setLogs)
				.values({
					...base,
					id: crypto.randomUUID(),
					sessionId: sid,
					sessionExerciseId: eid,
					exerciseId: e.ex,
					position: n,
					reps: e.reps,
					weightKg: e.kg ?? null,
					completedAt: at + position,
				})
				.run();
	}
}

/** Pain somewhere, for a week. */
function flag(u: RequestUser, region: Region) {
	db.insert(painFlags)
		.values({
			id: crypto.randomUUID(),
			userId: u.id,
			region,
			level: "amber",
			rule: "test",
			expiresAt: MON + 7 * DAY,
		})
		.run();
}

const EASY = {
	squat: "stal-sit-to-stand",
	push: "stal-wall-push-up",
	hinge: "stal-hip-hinge-drill",
	lunge: "stal-supported-split-squat",
	pull: "stal-prone-ytw",
};
const DUMBBELLS = {
	squat: "Goblet_Squat",
	push: "Dumbbell_Floor_Press",
	hinge: "Stiff-Legged_Dumbbell_Deadlift",
	lunge: "Dumbbell_Rear_Lunge",
	pull: "One-Arm_Dumbbell_Row",
};

describe("the start test", () => {
	test("nothing ticked, or not answered: the plan is as before", () => {
		const none = plan(user());
		expect(plan(user({ canDo: [] }))).toEqual(none);
		expect(plan(user({ canDo: [], focus: "whole" }))).toEqual(none);
		expect(exercises(user())).toMatchObject(EASY);
	});

	test("each tick moves its own exercise up and leaves the others", () => {
		for (const c of CAN_DO) {
			const ex = exercises(user({ canDo: [c] }));
			for (const k of Object.keys(EASY) as (keyof typeof EASY)[])
				expect([c, k, ex[k]]).toEqual([c, k, k === c ? DUMBBELLS[k] : EASY[k]]);
			expect(ex.core).toBe(c === "core" ? "Plank" : exercises(user()).core);
		}
	});

	test("all ticked: dumbbells from the first workout, on her own weights", () => {
		const u = user({ canDo: [...CAN_DO] });
		const { a, b } = plan(u);
		const kg = Object.fromEntries([...a, ...b].map((e) => [e.p, e.kg]));
		expect(exercises(u)).toMatchObject(DUMBBELLS);
		expect(kg).toMatchObject({
			squat: 10,
			push: 5,
			hinge: 10,
			lunge: 5,
			pull: 10,
			core: null,
		});
		// Two sets of each though she has no strength days; nothing ticked stays at one.
		expect([...a, ...b].every((e) => e.sets === 2)).toBe(true);
		expect(plan(user()).a.every((e) => e.sets === 1)).toBe(true);
	});

	test("only the ticked movement gets the second set", () => {
		const { a } = plan(user({ canDo: ["squat"] }));
		expect(a.map((e) => [e.p, e.sets])).toEqual([
			["squat", 2],
			["push", 1],
			["hinge", 1],
			["pull", 1],
			["core", 1],
			["carry", 1],
		]);
	});

	test("the second set stays after the first workout, also if she only did one", () => {
		for (const sets of [1, 2]) {
			const u = user({ canDo: [...CAN_DO] });
			log(u, MON - 2 * DAY, [
				{ slot: "squat@db", ex: "Goblet_Squat", reps: 12, kg: 10, sets },
			]);
			expect(plan(u).a[0]).toMatchObject({ ex: "Goblet_Squat", sets: 2 });
		}
	});

	test("all ticked at 30 minutes is 20–27 minutes of work, and the card says so", () => {
		const shown = (over: Partial<HealthProfile>) => {
			const u = user(over);
			const s = asUser(u, () => healthToday(MON))?.sessions ?? {};
			return [s["S-A"]?.full.minutes ?? 0, s["S-B"]?.full.minutes ?? 0];
		};
		for (const focus of ["whole", "glutes"] as const)
			for (const min of shown({ canDo: [...CAN_DO], focus })) {
				expect(min).toBeGreaterThanOrEqual(19);
				expect(min).toBeLessThanOrEqual(27);
			}
		for (const min of shown({})) expect(min).toBeLessThan(20);
		// Close to what she chose: her own number.
		expect(shown({ minutes: 20 })).toEqual([20, 20]);
	});

	test("without dumbbells, or with only heavy ones, she starts on what she ticked", () => {
		const eq = answers().equipment;
		for (const equipment of [
			{ ...eq, items: [], bands: [], dumbbellsKg: [] },
			{ ...eq, dumbbellsKg: [20] },
		] as HealthProfile["equipment"][]) {
			const ex = exercises(user({ canDo: [...CAN_DO], equipment }));
			expect(ex).toMatchObject({
				squat: "Bodyweight_Squat",
				push: "stal-knee-push-up",
				lunge: "stal-reverse-lunge",
			});
			const kg = plan(user({ canDo: [...CAN_DO], equipment })).a.map(
				(e) => e.kg,
			);
			expect(kg.filter((k) => k != null && k > 15)).toEqual([]);
		}
	});

	test("a tick never lowers a start her activity already earned", () => {
		const active = {
			days: 5,
			minutes: 60,
			strengthDays: 2 as const,
			walk30: "yes" as const,
		};
		const eq = {
			...answers().equipment,
			items: [],
			bands: [],
			dumbbellsKg: [],
		};
		const before = plan(user({ activity: active, equipment: eq }));
		const after = plan(
			user({ activity: active, equipment: eq, canDo: ["squat"] }),
		);
		expect(after.a[0]?.ex).toBe("Bodyweight_Squat");
		expect(after.a.slice(1)).toEqual(before.a.slice(1));
	});

	test("a slow squat she started on is still slow after her first workout", () => {
		const u = user({
			equipment: {
				...answers().equipment,
				items: [],
				bands: [],
				dumbbellsKg: [],
			},
			canDo: ["squat"],
		});
		const squat = (now?: number) =>
			asUser(u, () => healthToday(now ?? MON))?.sessions[
				"S-A"
			]?.full.exercises.find((e) => e.slot.startsWith("squat@"));
		expect(squat()).toMatchObject({
			exerciseId: "Bodyweight_Squat",
			tempo: "3-1-1",
		});
		log(u, MON, [
			{ slot: "squat@none", ex: "Bodyweight_Squat", reps: 13, sets: 2 },
		]);
		expect(squat(MON + DAY)).toMatchObject({
			exerciseId: "Bodyweight_Squat",
			tempo: "3-1-1",
			sets: 2,
		});
	});

	test("65+ starts one easier on the legs and hips", () => {
		const ex = exercises(user({ canDo: [...CAN_DO], ageBand: "65+" }));
		expect(ex).toMatchObject({
			squat: "Bodyweight_Squat",
			hinge: "Butt_Lift_Bridge",
			lunge: "stal-reverse-lunge",
			push: "Dumbbell_Floor_Press",
			pull: "One-Arm_Dumbbell_Row",
		});
	});

	test("once she has logged an exercise, the log decides", () => {
		const u = user();
		log(u, MON - 2 * DAY, [
			{ slot: "squat@db", ex: "Squats_-_With_Bands", reps: 12 },
			{ slot: "push@db", ex: "Incline_Push-Up", reps: 12 },
		]);
		const before = plan(u);
		save(u, { canDo: ["squat", "push"] });
		expect(plan(u)).toEqual(before);
		expect(exercises(u).squat).toBe("Squats_-_With_Bands");
	});

	test("answers from a form without the questions keep hers", () => {
		const u = user({ canDo: ["squat"], focus: "glutes" });
		save(u);
		expect(asUser(u, goalOf).health).toMatchObject({
			canDo: ["squat"],
			focus: "glutes",
		});
		save(u, { canDo: [], focus: "whole" });
		expect(asUser(u, goalOf).health).toMatchObject({
			canDo: [],
			focus: "whole",
		});
	});
});

describe("careful plans rule over the ticks and the focus", () => {
	const all = { canDo: [...CAN_DO], focus: "glutes" as const };
	const NO = {
		heart: false,
		chest_pain: false,
		dizziness: false,
		chronic: false,
		medication: false,
		joint: false,
		supervised: false,
	};
	const screen = defaultHealthProfile(MON).screen;
	const lightScreen = {
		...screen,
		...packScreen({ ...NO, chronic: true }, screen),
	};

	test("light, pregnancy and the first weeks after a birth: as without them", () => {
		const cases: Partial<HealthProfile>[] = [
			{ screen: lightScreen },
			{ pregnancy: { status: "pregnant", since: "2026-11-30", due: null } },
			{ pregnancy: { status: "postpartum", since: "2026-11-01", due: null } },
		];
		for (const over of cases) {
			const u = user({ ...over, ...all });
			const mode = asUser(u, () => healthToday(MON))?.mode;
			expect(mode).not.toBe("normal");
			expect(plan(u)).toEqual(plan(user(over)));
		}
	});

	test("a named joint or a pain flag anywhere: no tick counts, and the lightest pairs", () => {
		const some = {
			activity: {
				days: 3,
				minutes: 30,
				strengthDays: 1 as const,
				walk30: "yes" as const,
			},
		};
		for (const over of [{}, some])
			for (const region of ["back", "knee", "shoulder", "wrist"] as const) {
				const named = {
					...over,
					screen: { ...screen, regions: [region] as typeof screen.regions },
				};
				const ticked = user({ ...named, canDo: [...CAN_DO] });
				expect(plan(ticked)).toEqual(plan(user(named)));
				const flagged = user({ ...over, canDo: [...CAN_DO] });
				flag(flagged, region);
				const none = user(over);
				flag(none, region);
				expect(plan(flagged)).toEqual(plan(none));
				for (const u of [ticked, flagged])
					for (const e of [...plan(u).a, ...plan(u).b])
						expect(e.kg ?? 3).toBe(3);
			}
		const back = user({
			...all,
			screen: { ...screen, regions: ["back"] as typeof screen.regions },
		});
		expect(exercises(back)).toMatchObject(EASY);
		expect(exercises(back).glute).toBeUndefined();
	});

	test("pain in the back: the focus and the ticks rest until the flag is gone", () => {
		const u = user(all);
		expect(plan(u).a[0]?.p).toBe("glute");
		flag(u, "back");
		const held = exercises(u);
		expect(held.glute).toBeUndefined();
		expect(held).toMatchObject(EASY);
		expect(plan(u, MON + 7 * DAY).a[0]?.p).toBe("glute");
	});

	test("a flag in the middle of a focus week: no third session and no more sets than before", () => {
		for (const minutes of [20, 30, 45] as const) {
			const u = user({ ...all, minutes });
			const before = plan(u);
			// A third session, as after two good weeks.
			const week = db
				.select()
				.from(planWeeks)
				.where(eq(planWeeks.userId, u.id))
				.get();
			const a = week?.queue.find((q) => q.id === "S-A");
			if (!week || !a) throw new Error("no week");
			db.update(planWeeks)
				.set({
					targets: { ...week.targets, strengthN: 3 },
					queue: [...week.queue, { ...a, id: "S-C", label: "C", day: 4 }],
				})
				.where(eq(planWeeks.id, week.id))
				.run();
			expect(plan(u).c.length).toBeGreaterThan(0);
			const rounds = () =>
				asUser(u, () => healthToday(MON))?.sessions["S-A"]?.full.rounds ?? 0;
			const roundsBefore = rounds();
			flag(u, "knee");
			const h = asUser(u, () => healthToday(MON));
			expect(
				h?.queue.filter((q) => q.kind === "strength").map((q) => q.id),
			).toEqual(["S-A", "S-B"]);
			expect(h?.targets.strengthN).toBe(2);
			expect(rounds()).toBeLessThanOrEqual(roundsBefore);
			const after = plan(u);
			for (const key of ["a", "b"] as const)
				for (const e of after[key]) {
					const had = before[key].find((x) => x.p === e.p);
					if (had) expect(e.sets).toBeLessThanOrEqual(had.sets);
				}
		}
	});
});

describe("legs and glutes first", () => {
	test("nothing ticked: the hips start no harder than without it", () => {
		const eqp = answers().equipment;
		const kits: HealthProfile["equipment"][] = [
			{ ...eqp, items: ["mat"], bands: [], dumbbellsKg: [] },
			{ ...eqp, items: ["bands", "mat"], dumbbellsKg: [] },
			eqp,
			{ ...eqp, dumbbellsKg: [20, 25] },
			{ ...eqp, gym: "regularly" },
		];
		const active = { minutes: 30, walk30: "yes" as const };
		const tiers: HealthProfile["activity"][] = [
			{ ...active, days: 3, strengthDays: 1 },
			{ ...active, days: 5, strengthDays: 2 },
		];
		for (const equipment of kits)
			for (const activity of tiers)
				for (const ageBand of [null, "65+"] as const) {
					const gymDays = (
						equipment.gym === "regularly" ? [0, 1, 2, 3, 4] : []
					) as HealthProfile["gymDays"];
					const over = { equipment, activity, ageBand, gymDays };
					const level = gymDays.length
						? "gym"
						: equipment.dumbbellsKg.length
							? "db"
							: equipment.bands.length
								? "bands"
								: "none";
					const filter = {
						items: equipment.items,
						floorOk: true,
						jumpOk: false,
						noSupine: false,
						kg: equipment.dumbbellsKg,
					};
					const whole = ladderFor("hinge", level, filter).map((r) => r.ex);
					const today = exercises(user(over));
					const focus = exercises(user({ ...over, focus: "glutes" }));
					const top = whole.indexOf(today.hinge ?? "");
					expect(top).toBeGreaterThanOrEqual(0);
					for (const p of ["glute", "hinge"] as const) {
						const lowest = ladderFor(p, level, { ...filter, glutes: true })[0];
						if (focus[p] && focus[p] !== lowest?.ex)
							expect(whole.indexOf(focus[p])).toBeLessThanOrEqual(top);
					}
				}
	});

	test("the short version says how long it really takes", () => {
		for (const focus of ["whole", "glutes"] as const)
			for (const canDo of [[], [...CAN_DO]]) {
				const u = user({ focus, canDo });
				const s = asUser(u, () => healthToday(MON))?.sessions["S-A"]?.short;
				expect(s?.minutes).toBeGreaterThanOrEqual(11);
				expect(s?.minutes).toBeLessThanOrEqual(19);
			}
	});

	test("glutes lead both sessions and get about ten sets, with a pull and a push in each", () => {
		for (const canDo of [[], [...CAN_DO]])
			for (const minutes of [20, 30, 45] as const) {
				const { a, b, c } = plan(user({ focus: "glutes", canDo, minutes }));
				expect(c).toEqual([]);
				let glutes = 0;
				for (const s of [a, b]) {
					expect(s[0]?.p).toBe("glute");
					expect(s.map((e) => e.p)).toContain("pull");
					expect(s.map((e) => e.p)).toContain("push");
					for (const e of s)
						if (["glute", "squat", "lunge", "hinge"].includes(e.p))
							glutes += e.sets;
				}
				expect(glutes).toBeGreaterThanOrEqual(10);
				expect(glutes).toBeLessThanOrEqual(12);
			}
	});

	test("turning it on goes on from the hip thrusts she has logged, and off again back", () => {
		const u = user({ canDo: [...CAN_DO] });
		log(u, MON - 2 * DAY, [
			{ slot: "hinge@db", ex: "stal-dumbbell-hip-thrust", reps: 12, kg: 10 },
		]);
		expect(exercises(u).hinge).toBe("stal-dumbbell-hip-thrust");
		save(u, { canDo: [...CAN_DO], focus: "glutes" });
		const on = plan(u).a;
		expect(on[0]).toMatchObject({
			p: "glute",
			ex: "stal-dumbbell-hip-thrust",
			target: 13,
			kg: 10,
		});
		// The hinge slot has its own exercise: never the same one twice in a workout.
		expect(on.find((e) => e.p === "hinge")?.ex).toBe(DUMBBELLS.hinge);
		save(u, { canDo: [...CAN_DO], focus: "whole" });
		expect(exercises(u).hinge).toBe("stal-dumbbell-hip-thrust");
	});

	test("gym days lead with the glutes and squat with the barbell once the squat is ticked", () => {
		const u = user({
			focus: "glutes",
			canDo: [...CAN_DO],
			equipment: { ...answers().equipment, gym: "regularly" },
			gymDays: [0, 2, 4],
			days: [0, 2, 4],
		});
		const { a } = plan(u);
		expect(a[0]?.p).toBe("glute");
		expect(a.find((e) => e.p === "squat")?.ex).toBe("Barbell_Squat");
	});
});
