// Where a plan starts and how it gets to the dumbbells: the start test, her own weights, the
// changed ladders with old logs, and the "Legs and glutes first" sessions.
import { describe, expect, test } from "bun:test";
import {
	gymStart,
	isGluteExercise,
	type LadderFilter,
	ladderFor,
	nextStep,
	PATTERNS,
	type Pattern,
	passedTest,
	prevStep,
	startKg,
	startOn,
	testedRank,
} from "./ladders.ts";
import {
	CAN_DO,
	canTestRow,
	defaultHealthProfile,
	type EquipLevel,
} from "./profile.ts";
import {
	type Exposure,
	type LoadKind,
	type PatternState,
	type ProgressCtx,
	replay,
} from "./progression.ts";
import { type SessionPlan, strengthSession } from "./session.ts";
import { type PlanInput, planWeek, type WeekHistory } from "./week.ts";

const NOW = Date.parse("2026-12-02T08:00:00Z");
const DAY = 86_400_000;
const COARSE = [3, 5, 10];

const filter = (over: Partial<LadderFilter> = {}): LadderFilter => ({
	items: ["bands", "dumbbells", "mat"],
	floorOk: true,
	jumpOk: false,
	noSupine: false,
	kg: COARSE,
	...over,
});

const load = (id: string): LoadKind =>
	/band/i.test(id)
		? { kind: "band" }
		: /dumbbell|goblet|kettlebell|farmers|suitcase/i.test(id)
			? { kind: "kg", step: 2 }
			: { kind: "bw" };

function ctx(
	pattern: Pattern,
	over: Partial<ProgressCtx> & { f?: LadderFilter } = {},
): ProgressCtx {
	const { f, ...rest } = over;
	const level = over.level ?? "db";
	return {
		pattern,
		level,
		ladder: ladderFor(pattern, level, f ?? filter()),
		startRank: 0,
		startSets: 1,
		conservative: false,
		hold: false,
		bands: ["light", "medium", "heavy"],
		dumbbellsKg: f?.kg ?? COARSE,
		loadOf: load,
		now: NOW,
		...rest,
	};
}

/** Logs two days apart, the last one two days ago. */
const logs = (
	...list: [
		ex: string,
		reps: number[],
		effort: Exposure["effort"],
		kg?: number,
	][]
): Exposure[] =>
	list.map(([exerciseId, reps, effort, kg], i) => ({
		at: NOW - (list.length - i) * 2 * DAY,
		exerciseId,
		reps,
		seconds: [],
		kg: kg ?? null,
		band: null,
		effort,
	}));

const placed = (
	pattern: Pattern,
	o: {
		level?: EquipLevel;
		f?: LadderFilter;
		older?: boolean;
	} = {},
) => {
	const level = o.level ?? "db";
	const f = o.f ?? filter();
	const ladder = ladderFor(pattern, level, f);
	const rank = testedRank(pattern, level, ladder, f.kg ?? [], o.older === true);
	return rank < 0 ? null : ladder[rank];
};

describe("the way to the dumbbells", () => {
	test("with dumbbells that fit, each ladder goes from the basic movement to the weight", () => {
		const path = (pattern: Pattern, f = filter()) => {
			const l = ladderFor(pattern, "db", f);
			const out: string[] = [];
			for (let i = 0; i < l.length; i = nextStep(l, i))
				out.push(l[i]?.ex ?? "");
			return out;
		};
		expect(path("squat")).toEqual([
			"stal-sit-to-stand",
			"Bodyweight_Squat",
			"Goblet_Squat",
			"Dumbbell_Squat",
		]);
		expect(path("hinge")).toEqual([
			"stal-hip-hinge-drill",
			"Butt_Lift_Bridge",
			"Stiff-Legged_Dumbbell_Deadlift",
			"stal-dumbbell-hip-thrust",
			"Kettlebell_One-Legged_Deadlift",
		]);
		expect(path("push")).toEqual([
			"stal-wall-push-up",
			"Incline_Push-Up",
			"stal-knee-push-up",
			"Dumbbell_Floor_Press",
		]);
		expect(path("pull")).toEqual([
			"stal-prone-ytw",
			"One-Arm_Dumbbell_Row",
			"Bent_Over_Two-Dumbbell_Row",
		]);
		expect(path("lunge").slice(0, 4)).toEqual([
			"stal-supported-split-squat",
			"stal-split-squat",
			"stal-reverse-lunge",
			"Dumbbell_Rear_Lunge",
		]);
		expect(path("glute")).toEqual([
			"Butt_Lift_Bridge",
			"stal-dumbbell-hip-thrust",
			"stal-single-leg-hip-thrust",
		]);
	});

	test("the variations stay as steps without dumbbells, or with only heavy ones", () => {
		for (const [level, f] of [
			["none", filter({ items: [], kg: [] })],
			["bands", filter({ items: ["bands"], kg: [] })],
			["db", filter({ kg: [20, 24] })],
		] as const)
			for (const p of PATTERNS) {
				const l = ladderFor(p, level, f);
				for (let i = 0; i < l.length; i++) expect(nextStep(l, i)).toBe(i + 1);
			}
		// Pregnancy takes the floor press away: nothing to hurry to, so nothing is passed by.
		const push = ladderFor("push", "db", filter({ noSupine: true }));
		expect(push.some((r) => r.alt)).toBe(false);
	});

	test("prevStep passes the variations by on the way down too", () => {
		const l = ladderFor("squat", "db", filter());
		const goblet = l.findIndex((r) => r.ex === "Goblet_Squat");
		expect(l[prevStep(l, goblet)]).toEqual({ ex: "Bodyweight_Squat" });
		expect(prevStep(l, 0)).toBe(0);
	});

	test("first weights come from her own list", () => {
		expect(startKg("squat", COARSE, true)).toBe(10);
		expect(startKg("hinge", COARSE, true)).toBe(10);
		expect(startKg("pull", COARSE, true)).toBe(10);
		expect(startKg("push", COARSE, true)).toBe(5);
		expect(startKg("lunge", COARSE, true)).toBe(5);
		// Not tested: at most 5 kg. Nothing that light: her lightest.
		expect(startKg("squat", COARSE, false)).toBe(5);
		expect(startKg("squat", [8, 12], false)).toBe(8);
		expect(startKg("pull", [4, 6, 8, 16], true)).toBe(8);
	});
});

describe("the start test", () => {
	test("each tick starts its pattern on the dumbbell version", () => {
		const want: Partial<Record<Pattern, string>> = {
			squat: "Goblet_Squat",
			push: "Dumbbell_Floor_Press",
			hinge: "Stiff-Legged_Dumbbell_Deadlift",
			glute: "stal-dumbbell-hip-thrust",
			lunge: "Dumbbell_Rear_Lunge",
			pull: "One-Arm_Dumbbell_Row",
			carry: "Farmers_Walk",
			core: "Plank",
		};
		for (const [p, ex] of Object.entries(want))
			expect(placed(p as Pattern)?.ex).toBe(ex);
		// A tick speaks for its own pattern only (bridges for the hip thrust, the row for carries).
		for (const c of CAN_DO)
			expect(PATTERNS.filter((p) => passedTest(p, [c]))).toEqual(
				c === "hinge"
					? PATTERNS.filter((p) =>
							["hinge", "glute", "abduct", "legcurl"].includes(p),
						)
					: c === "pull"
						? ["pull", "carry"]
						: [c],
			);
		expect(PATTERNS.some((p) => passedTest(p, undefined))).toBe(false);
	});

	test("no dumbbells, or none light enough: the movement she ticked", () => {
		for (const [level, f] of [
			["none", filter({ items: [], kg: [] })],
			["db", filter({ items: ["dumbbells"], kg: [20] })],
		] as const) {
			expect(placed("squat", { level, f })).toMatchObject({
				ex: "Bodyweight_Squat",
				tempo: "3-1-1",
			});
			expect(placed("push", { level, f })?.ex).toBe("stal-knee-push-up");
			expect(placed("hinge", { level, f })?.ex).toBe("Single_Leg_Glute_Bridge");
			expect(placed("lunge", { level, f })?.ex).toBe("stal-reverse-lunge");
			expect(placed("pull", { level, f })).toBeNull();
		}
		// No floor: no knee push-up or floor press to start on, so nothing changes.
		expect(placed("push", { f: filter({ floorOk: false }) })).toBeNull();
	});

	test("65+ starts one step easier on the legs and hips, not on the arms", () => {
		expect(placed("squat", { older: true })?.ex).toBe("Bodyweight_Squat");
		expect(placed("squat", { older: true })?.tempo).toBeUndefined();
		expect(placed("lunge", { older: true })?.ex).toBe("stal-reverse-lunge");
		expect(placed("hinge", { older: true })?.ex).toBe("Butt_Lift_Bridge");
		expect(placed("push", { older: true })?.ex).toBe("Dumbbell_Floor_Press");
		expect(placed("pull", { older: true })?.ex).toBe("One-Arm_Dumbbell_Row");
	});

	test("gym days start on one main exercise per slot, and the second version on its own", () => {
		const on = (p: Pattern, second = false) => {
			const l = ladderFor(p, "gym", filter());
			return l[gymStart("gym", l, second)]?.ex;
		};
		expect(on("squat")).toBe("Leg_Press");
		expect(on("lunge", true)).toBe("Dumbbell_Step_Ups");
		for (const second of [false, true])
			expect(on("hinge", second)).toBe("Stiff-Legged_Dumbbell_Deadlift");
		expect(on("pull")).toBe("Seated_Cable_Rows");
		expect(on("pull", true)).toBe("Wide-Grip_Lat_Pulldown");
		expect(on("push")).toBe("Leverage_Chest_Press");
		expect(on("push", true)).toBe("Incline_Dumbbell_Press");
		expect(on("core")).toBeUndefined();
	});

	test("the row is only asked about with about 10 kg at home", () => {
		expect(canTestRow([3, 5, 10])).toBe(true);
		expect(canTestRow([4, 8])).toBe(true);
		expect(canTestRow([3, 5])).toBe(false);
		expect(canTestRow([20])).toBe(false);
		expect(canTestRow([])).toBe(false);
	});
});

describe("the focus splits the hinge ladder and moves nobody up", () => {
	const kits: [EquipLevel, Partial<LadderFilter>][] = [
		["none", { items: ["mat"], kg: [] }],
		["bands", { items: ["bands", "mat"], kg: [] }],
		["db", {}],
		["db", { items: ["dumbbells", "mat"] }],
		["db", { kg: [20, 25] }],
		["gym", {}],
	];
	test("no tick: at or below today's start; ticked: at or below the tested step", () => {
		for (const [level, over] of kits)
			for (const older of [false, true]) {
				const f = filter(over);
				const whole = ladderFor("hinge", level, f);
				const at = (ex: string | undefined) =>
					whole.findIndex((r) => r.ex === ex);
				const focus = { ...f, glutes: true };
				for (let from = 0; from < whole.length; from++) {
					expect(startOn("hinge", level, f, from, null)).toBe(from);
					for (const p of ["hinge", "glute"] as const) {
						const ladder = ladderFor(p, level, focus);
						const start = startOn(p, level, focus, from, null);
						// At or below today's start, unless the slot's easiest is already above it.
						if (start > 0)
							expect(at(ladder[start]?.ex)).toBeLessThanOrEqual(from);
						const own = p === "glute" ? ladder : whole;
						const top = testedRank(p, level, own, f.kg ?? [], older);
						const ticked = startOn(p, level, focus, 0, { older });
						if (ticked > 0)
							expect(
								own.findIndex((r) => r.ex === ladder[ticked]?.ex),
							).toBeLessThanOrEqual(top);
						expect(
							startOn(p, level, focus, from, { older }),
						).toBeGreaterThanOrEqual(start);
					}
				}
			}
	});
});

describe("coarse pairs: 3, 5 and 10 kg", () => {
	const at = (p: Pattern, ex: string, over: Partial<ProgressCtx> = {}) => {
		const c = ctx(p, { tested: true, ...over });
		return { ...c, startRank: c.ladder.findIndex((r) => r.ex === ex) };
	};

	test("first time easy at 15: the next pair, or the next step when there is none", () => {
		const lunge = replay(
			at("lunge", "Dumbbell_Rear_Lunge"),
			logs(["Dumbbell_Rear_Lunge", [15], "easy", 5]),
		);
		expect(lunge).toMatchObject({ loadKg: 10, reason: "ADD_LOAD", target: 8 });
		const squat = replay(
			at("squat", "Goblet_Squat"),
			logs(["Goblet_Squat", [15], "easy", 10]),
		);
		expect(squat.rung.ex).toBe("Dumbbell_Squat");
		expect(squat.reason).toBe("CALIBRATE_UP");
	});

	test("the floor press waits for 20 before 5 → 10, and an easy 20 is enough", () => {
		const c = at("push", "Dumbbell_Floor_Press");
		const first = logs(["Dumbbell_Floor_Press", [15], "easy", 5]);
		expect(replay(c, first)).toMatchObject({
			loadKg: 5,
			repMax: 20,
			target: 20,
			reason: "REP_CAP_20",
		});
		const easy = replay(
			c,
			logs(
				["Dumbbell_Floor_Press", [15], "easy", 5],
				["Dumbbell_Floor_Press", [20], "easy", 5],
			),
		);
		expect(easy).toMatchObject({
			loadKg: 10,
			repMax: 15,
			target: 8,
			tempo: null,
			reason: "ADD_LOAD",
		});
		// 20 that are only good: slow lowering first, then the heavier pair.
		const good = logs(
			["Dumbbell_Floor_Press", [15], "easy", 5],
			["Dumbbell_Floor_Press", [20], "good", 5],
			["Dumbbell_Floor_Press", [20], "good", 5],
		);
		expect(replay(c, good).reason).toBe("SLOW_LOWERING");
		const slow = logs(
			["Dumbbell_Floor_Press", [15], "easy", 5],
			["Dumbbell_Floor_Press", [20], "good", 5],
			["Dumbbell_Floor_Press", [20], "good", 5],
			["Dumbbell_Floor_Press", [20], "good", 5],
			["Dumbbell_Floor_Press", [20], "good", 5],
		);
		expect(replay(c, slow)).toMatchObject({ loadKg: 10, reason: "ADD_LOAD" });
		// 3 → 5 kg is a small step for the arms too.
		expect(
			replay(c, logs(["Dumbbell_Floor_Press", [15], "easy", 3])).loadKg,
		).toBe(5);
	});

	test("too heavy: back to the lighter pair, not off the exercise", () => {
		const c = at("squat", "Goblet_Squat");
		const down = replay(c, logs(["Goblet_Squat", [4], "hard", 10]));
		expect(down).toMatchObject({ loadKg: 5, reason: "CALIBRATE_DOWN" });
		expect(down.rung.ex).toBe("Goblet_Squat");
		const press = replay(
			at("push", "Dumbbell_Floor_Press"),
			logs(
				["Dumbbell_Floor_Press", [15], "easy", 5],
				["Dumbbell_Floor_Press", [20], "easy", 5],
				["Dumbbell_Floor_Press", [5], "hard", 10],
				["Dumbbell_Floor_Press", [5], "hard", 10],
			),
		);
		expect(press).toMatchObject({ loadKg: 5, reason: "RUNG_TOO_HARD" });
		// On the lightest pair already: the step below.
		expect(replay(c, logs(["Goblet_Squat", [4], "hard", 3])).rung).toEqual({
			ex: "Bodyweight_Squat",
		});
	});

	test("after a break: the step just below, the in-between ones too, on the lightest", () => {
		const from = (ex: string, kg: number) =>
			replay(
				at("squat", "Goblet_Squat", { dumbbellsKg: [5, 10, 16, 20] }),
				logs([ex, [12], "good", kg]).map((e) => ({
					...e,
					at: NOW - 20 * DAY,
				})),
			);
		expect(from("Goblet_Squat", 10)).toMatchObject({
			rung: { ex: "Squats_-_With_Bands" },
			band: "light",
			loadKg: null,
			reason: "REENTRY",
		});
		// Easy before the break put her on the goblet squat: still nothing harder than she did.
		const easy = logs(["Bodyweight_Squat", [15], "easy"]).map((e) => ({
			...e,
			at: NOW - 20 * DAY,
		}));
		const plain = at("squat", "Bodyweight_Squat");
		expect(replay({ ...plain, now: NOW - 18 * DAY }, easy).rung.ex).toBe(
			"Goblet_Squat",
		);
		expect(replay(plain, easy).rung).toEqual({ ex: "Bodyweight_Squat" });
		expect(from("Dumbbell_Squat", 20)).toMatchObject({
			rung: { ex: "Goblet_Squat" },
			loadKg: 5,
			reason: "REENTRY",
		});
	});

	test("with pain somewhere every first weight is the lightest pair", () => {
		for (const p of ["squat", "push", "hinge", "lunge", "pull"] as const)
			for (const r of ladderFor(p, "db", filter()))
				if (load(r.ex).kind === "kg")
					expect(
						replay(at(p, r.ex, { tested: true, lightest: true }), []).loadKg,
					).toBe(3);
	});

	test("no tick: the movement first, then the dumbbells within a few easy sessions", () => {
		const c = ctx("squat", { fastStart: true });
		expect(replay(c, []).rung.ex).toBe("stal-sit-to-stand");
		const one = logs(["stal-sit-to-stand", [15], "easy"]);
		expect(replay(c, one).rung).toEqual({ ex: "Bodyweight_Squat" });
		const two = replay(
			c,
			logs(
				["stal-sit-to-stand", [15], "easy"],
				["Bodyweight_Squat", [15], "easy"],
			),
		);
		expect(two.rung.ex).toBe("Goblet_Squat");
		expect(two.loadKg).toBe(5);
	});
});

describe("old logs on the changed ladders", () => {
	test("every exercise she last did keeps its place and weight", () => {
		for (const p of PATTERNS)
			for (const tested of [false, true]) {
				const c = ctx(p, { tested });
				for (const r of c.ladder) {
					const kg = load(r.ex).kind === "kg" ? 10 : undefined;
					const e: Exposure = {
						...(logs([r.ex, [12, 12], "good", kg])[0] as Exposure),
						...(r.iso || r.carry ? { reps: [], seconds: [25] } : {}),
						band: load(r.ex).kind === "band" ? "medium" : null,
					};
					// The same wherever her answers would have started her.
					for (const startRank of [0, 2, c.ladder.length - 1]) {
						const s = replay({ ...c, startRank }, [
							{ ...e, at: e.at - 2 * DAY },
							e,
						]);
						expect(s.rung.ex).toBe(r.ex);
						expect(s.loadKg).toBe(kg ?? null);
						if (e.band) expect(s.band).toBe("medium");
					}
				}
			}
	});

	test("the slow and paused squats are kept: the nearest step at or below where she was", () => {
		const c = ctx("squat", { f: filter({ items: ["mat"] }), level: "none" });
		const steps = c.ladder.flatMap((r, i) =>
			r.ex === "Bodyweight_Squat" ? [i] : [],
		);
		expect(steps.length).toBeGreaterThan(1);
		const fair = logs(["Bodyweight_Squat", [10], "good"]);
		for (const startRank of steps) {
			const s = replay({ ...c, startRank }, fair);
			expect(s.rung).toEqual(c.ladder[startRank] as typeof s.rung);
		}
		// Easy all the way: through each of them and on, never back to the plain one.
		let rank = 0;
		const easy: Exposure[] = [];
		for (let i = 0; i < 16; i++) {
			const s = replay(
				{ ...c, startRank: steps[0] as number, now: NOW + i * 2 * DAY },
				easy,
			);
			expect(s.rank).toBeGreaterThanOrEqual(rank);
			rank = s.rank;
			const timed = s.rung.iso === true;
			easy.push({
				at: NOW + i * 2 * DAY,
				exerciseId: s.rung.ex,
				reps: timed ? [] : Array(s.sets).fill(s.repMax),
				seconds: timed ? Array(s.sets).fill(60) : [],
				kg: null,
				band: null,
				effort: "easy",
			});
		}
		expect(rank).toBeGreaterThan(steps.at(-1) as number);
	});

	test("from a band squat the next step is the goblet squat", () => {
		const s = replay(
			ctx("squat", { bands: ["light"] }),
			logs(
				["Squats_-_With_Bands", [12], "good"],
				["Squats_-_With_Bands", [15], "easy"],
			),
		);
		expect(s.rung.ex).toBe("Goblet_Squat");
	});

	test("a harder version she asked for before still counts", () => {
		const c = ctx("squat", { startRank: 1 });
		const slow = replay(
			c,
			[],
			[{ at: NOW - DAY, exerciseId: "Bodyweight_Squat" }],
		);
		expect(slow.rung).toMatchObject({ ex: "Bodyweight_Squat", tempo: "3-1-1" });
		const goblet = replay(
			c,
			[],
			[{ at: NOW - DAY, exerciseId: "Goblet_Squat" }],
		);
		expect(goblet.rung.ex).toBe("Goblet_Squat");
		// Two steps up is still refused.
		const far = replay(
			c,
			[],
			[{ at: NOW - DAY, exerciseId: "Dumbbell_Squat" }],
		);
		expect(far.rank).toBe(1);
	});
});

describe("sessions with and without the focus", () => {
	const f = filter({ glutes: true });
	const statesFor = (
		tested: boolean,
		sets = 1,
		use = f,
	): Map<Pattern, PatternState> =>
		new Map(
			PATTERNS.flatMap((p) => {
				const c = ctx(p, { f: use, tested, startSets: sets });
				if (c.ladder.length === 0) return [];
				const rank = tested ? testedRank(p, "db", c.ladder, COARSE, false) : 0;
				return [[p, replay({ ...c, startRank: Math.max(0, rank) }, [])]];
			}),
		);
	const LEGS = ["glute", "squat", "lunge", "hinge"];
	const pat = (s: SessionPlan) =>
		s.exercises.map((e) => e.slot.split("@")[0] ?? "");
	const setsIn = (s: SessionPlan, ps: readonly string[]) =>
		s.exercises
			.filter((e) => ps.includes(e.slot.split("@")[0] ?? ""))
			.reduce((n, e) => n + e.sets, 0);
	const all = (s: SessionPlan) => setsIn(s, PATTERNS);
	const session = (
		glutes: boolean,
		minutes: number,
		label: "A" | "B" | "C" = "A",
		o: { version?: "full" | "short"; sets?: number; tested?: boolean } = {},
	) =>
		strengthSession({
			label,
			minutes,
			version: o.version ?? "full",
			states: statesFor(o.tested ?? true, o.sets ?? 1),
			easy: false,
			glutes,
		});

	test("20, 30 and 45 minutes: three for the legs led by the glutes, a pull and a push", () => {
		for (const minutes of [20, 30, 45])
			for (const label of ["A", "B", "C"] as const)
				for (const sets of [1, 2, 3])
					for (const tested of [true, false]) {
						const s = session(true, minutes, label, { sets, tested });
						const ps = pat(s);
						expect(ps[0]).toBe("glute");
						expect(ps.filter((p) => LEGS.includes(p))).toHaveLength(3);
						expect(ps).toContain("hinge");
						expect(ps).toContain("pull");
						expect(ps).toContain("push");
						expect(ps).not.toContain("carry");
						expect(new Set(s.exercises.map((e) => e.exerciseId)).size).toBe(
							ps.length,
						);
						expect(setsIn(s, LEGS)).toBeGreaterThanOrEqual(
							setsIn(s, ["pull", "push", "core"]) - (sets === 1 ? 0 : 1),
						);
						// Stop with two or three left, never to failure.
						for (const e of s.exercises)
							expect(e.targetRir).toBeGreaterThanOrEqual(2);
					}
		expect(session(true, 20).format).toBe("circuit");
		expect(session(true, 30).format).toBe("pairs");
		expect(session(true, 45).format).toBe("full");
	});

	test("about ten sets a week for the glutes, and at most one exercise more than before", () => {
		for (const minutes of [20, 30, 45])
			for (const sets of [1, 2]) {
				const week = (["A", "B"] as const).map((l) =>
					session(true, minutes, l, { sets }),
				);
				const glutes = week.reduce((n, s) => n + setsIn(s, LEGS), 0);
				expect(glutes).toBeGreaterThanOrEqual(10);
				expect(glutes).toBeLessThanOrEqual(12);
				for (const [i, l] of (["A", "B"] as const).entries())
					expect(all(week[i] as SessionPlan)).toBeLessThanOrEqual(
						all(session(false, minutes, l, { sets })) + 2,
					);
			}
	});

	test("first workout with everything ticked is all dumbbells but the plank", () => {
		const s = session(true, 30);
		expect(
			s.exercises.map((e) => [e.exerciseId, e.sets, e.target, e.loadKg]),
		).toEqual([
			["stal-dumbbell-hip-thrust", 2, 15, 10],
			["One-Arm_Dumbbell_Row", 1, 15, 10],
			["Goblet_Squat", 2, 15, 10],
			["Dumbbell_Floor_Press", 1, 15, 5],
			["Stiff-Legged_Dumbbell_Deadlift", 1, 15, 10],
			["Plank", 1, 20, null],
		]);
	});

	test("short on time, the upper body gives sets before the glutes but stays in", () => {
		const s = session(true, 31, "B", { sets: 3 });
		const by = (p: string) => setsIn(s, [p]);
		expect(by("glute")).toBeGreaterThanOrEqual(by("pull"));
		expect(by("lunge")).toBeGreaterThanOrEqual(by("push"));
		expect(by("pull")).toBeGreaterThanOrEqual(1);
		expect(by("push")).toBeGreaterThanOrEqual(1);
		expect(by("glute")).toBe(3);
	});

	test("the 10-minute version: glutes, a leg exercise, a pull and a push", () => {
		expect(pat(session(true, 30, "A", { version: "short" }))).toEqual([
			"glute",
			"pull",
			"squat",
			"push",
		]);
		expect(pat(session(true, 30, "B", { version: "short" }))).toEqual([
			"glute",
			"pull",
			"lunge",
			"push",
		]);
		expect(pat(session(false, 30, "A", { version: "short" }))).toEqual([
			"squat",
			"push",
			"hinge",
			"pull",
		]);
	});

	test("no floor: no hip thrust, so squat and lunge both lead", () => {
		const s = strengthSession({
			label: "A",
			minutes: 30,
			version: "full",
			states: statesFor(false, 1, filter({ glutes: true, floorOk: false })),
			easy: false,
			glutes: true,
		});
		expect(pat(s).filter((p) => LEGS.includes(p))).toEqual([
			"squat",
			"lunge",
			"hinge",
		]);
	});

	test("without the focus the session and the hinge ladder are as before", () => {
		for (const minutes of [20, 30, 45])
			expect(pat(session(false, minutes))).toEqual(
				["squat", "push", "hinge", "pull", "core", "carry"].slice(
					0,
					minutes === 20 ? 5 : 6,
				),
			);
		expect(
			ladderFor("hinge", "db", filter()).some((r) => isGluteExercise(r.ex)),
		).toBe(true);
		expect(ladderFor("hinge", "db", f).some((r) => isGluteExercise(r.ex))).toBe(
			false,
		);
	});
});

describe("a third session with the focus", () => {
	const done = (completion: number): WeekHistory => ({
		targets: { aerobicMin: 60, strengthN: 2, mobilityN: 2, balanceN: 0 },
		movementMin: 60,
		completion,
	});
	const strength = (over: Partial<PlanInput>, days = [0, 1, 3, 5]) =>
		planWeek({
			profile: {
				...defaultHealthProfile(NOW),
				days: days as PlanInput["profile"]["days"],
				focus: "glutes",
			},
			mode: "normal",
			weekStart: "2026-11-30",
			last: done(0.9),
			before: done(0.8),
			energyLow: false,
			maintenance: false,
			daysOff: 1,
			glutes: true,
			...over,
		}).queue.filter((q) => q.kind === "strength").length;

	test("only with four days or more and two good weeks behind her", () => {
		expect(strength({})).toBe(3);
		expect(strength({}, [0, 2, 4])).toBe(2);
		expect(strength({ glutes: false })).toBe(2);
		expect(strength({ last: null, before: null, daysOff: null })).toBe(2);
		expect(strength({ before: null })).toBe(2);
		expect(strength({ last: done(0.5) })).toBe(2);
		expect(strength({ energyLow: true })).toBe(2);
		expect(strength({ maintenance: true })).toBe(2);
		expect(strength({ daysOff: 9 })).toBe(2);
	});
});
