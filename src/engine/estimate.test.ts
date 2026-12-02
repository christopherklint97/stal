import { describe, expect, test } from "bun:test";
import { loadFromE1rm } from "./comeback.ts";
import {
	type EstimateExercise,
	estimateE1rm,
	familyOf,
	NO_ESTIMATE,
	RATIOS,
	START_FACTOR,
	strengthRefs,
	transferE1rm,
} from "./estimate.ts";
import { type PrescribeInput, prescribe } from "./progression.ts";
import { DEFAULT_SETTINGS, type LoadType } from "./settings.ts";
import { validateDraft } from "./validate.ts";

const ex = (
	id: string,
	loadType: LoadType,
	primary: string[],
	mechanic: "compound" | "isolation" = "compound",
	name = id.replaceAll("_", " "),
): EstimateExercise => ({ id, name, loadType, mechanic, primary });

const BENCH = ex("Barbell_Bench_Press_-_Medium_Grip", "barbell", ["chest"]);
const INCLINE_DB = ex("Incline_Dumbbell_Press", "dumbbell", ["chest"]);
const SQUAT = ex("Barbell_Squat", "barbell", ["quadriceps"]);
const FRONT_SQUAT = ex("Front_Barbell_Squat", "barbell", ["quadriceps"]);
const ROW = ex("Bent_Over_Barbell_Row", "barbell", ["middle back"]);
const DB_ROW = ex("Bent_Over_Two-Dumbbell_Row", "dumbbell", ["middle back"]);
const LEG_PRESS = ex("Leg_Press", "machine", ["quadriceps"]);
const LATERAL = ex(
	"Side_Lateral_Raise",
	"dumbbell",
	["shoulders"],
	"isolation",
);
const FACE_PULL = ex("Face_Pull", "cable", ["shoulders"]);
const OHP = ex("Standing_Military_Press", "barbell", ["shoulders"]);
const PUSHDOWN = ex(
	"Triceps_Pushdown_-_Rope_Attachment",
	"cable",
	["triceps"],
	"isolation",
);

const ref = (exercise: EstimateExercise, e1rm: number, at = 1) => ({
	exerciseId: exercise.id,
	e1rm,
	at,
	exercise,
});

describe("movement families", () => {
	test("listed exercises use the table", () => {
		expect(familyOf(BENCH)).toBe("press_h");
		expect(familyOf(FRONT_SQUAT)).toBe("squat");
		expect(familyOf(DB_ROW)).toBe("row");
		expect(familyOf(PUSHDOWN)).toBe("triceps");
	});

	test("custom exercises by name (English and Swedish), then muscles", () => {
		const custom = (
			name: string,
			primary: string[],
			mechanic: "compound" | "isolation" = "compound",
			loadType: LoadType = "machine",
		) => familyOf(ex(`custom-${name}`, loadType, primary, mechanic, name));
		expect(custom("Hammer chest press", ["chest"])).toBe("press_h");
		expect(custom("Lårcurl i maskin", ["hamstrings"], "isolation")).toBe(
			"leg_curl",
		);
		expect(custom("Spider curl", ["biceps"], "isolation")).toBe("curl");
		expect(custom("Hantelrodd på bänk", ["middle back"])).toBe("row");
		expect(custom("Kabelrodd", ["lats"])).toBe("row");
		expect(custom("Latsdrag smalt grepp", ["lats"])).toBe("pull_v");
		expect(custom("Pendulum squat", ["quadriceps"])).toBe("squat");
		expect(custom("Rear delt fly", ["shoulders"], "isolation")).toBe(
			"rear_delt",
		);
		expect(custom("Face pull rope", ["shoulders"], "compound", "cable")).toBe(
			"rear_delt",
		);
		expect(custom("Upright Barbell Row", ["shoulders"])).toBe(null);
		expect(custom("Front Dumbbell Raise", ["shoulders"], "isolation")).toBe(
			null,
		);
		expect(
			custom("Cable Seated Lateral Raise", ["shoulders"], "isolation"),
		).toBe("raise");
		expect(custom("Iso-lateral chest press", ["chest"])).toBe("press_h");
		expect(custom("Hip thrust maskin", ["glutes"])).toBe("thrust");
		expect(custom("Barbell Rear Delt Row", ["shoulders"])).toBe("rear_delt");
		expect(custom("Pec deck", ["chest"], "isolation")).toBe("fly");
		// No keyword: the primary muscles and the mechanic decide.
		expect(custom("Plate-loaded thing", ["chest"])).toBe("press_h");
		expect(custom("Mystery press", ["shoulders"])).toBe("press_v");
		expect(custom("Kickback machine", ["glutes"], "isolation")).toBe(null);
		// Assisted machines invert the load; core work has nothing to transfer.
		expect(custom("Assisted pull-up", ["lats"])).toBe(null);
		expect(custom("Cable crunch", ["abdominals"], "isolation", "cable")).toBe(
			null,
		);
	});

	test("every family's anchor is 1 and every ratio is positive", () => {
		for (const spec of Object.values(RATIOS)) {
			expect(Object.values(spec.ratios)[0]).toBe(1);
			for (const r of [
				...Object.values(spec.ratios),
				...Object.values(spec.byLoad),
			])
				expect(r).toBeGreaterThan(0);
		}
	});
});

describe("start estimates", () => {
	test("incline dumbbell press from flat bench (per dumbbell)", () => {
		const e = estimateE1rm(INCLINE_DB, [ref(BENCH, 100)]);
		expect(e?.fromId).toBe(BENCH.id);
		expect(e?.e1rm).toBeCloseTo(100 * 0.33 * START_FACTOR);
	});

	test("front squat from back squat, dumbbell row from barbell row", () => {
		expect(estimateE1rm(FRONT_SQUAT, [ref(SQUAT, 140)])?.e1rm).toBeCloseTo(
			140 * 0.8 * START_FACTOR,
		);
		expect(estimateE1rm(DB_ROW, [ref(ROW, 80)])?.e1rm).toBeCloseTo(
			80 * 0.35 * START_FACTOR,
		);
	});

	test("nothing crosses families", () => {
		expect(estimateE1rm(OHP, [ref(BENCH, 100)])).toBeNull();
		expect(estimateE1rm(SQUAT, [ref(BENCH, 100)])).toBeNull();
		expect(estimateE1rm(BENCH, [ref(PUSHDOWN, 40)])).toBeNull();
		expect(estimateE1rm(FACE_PULL, [ref(LATERAL, 21)])).toBeNull();
		expect(
			estimateE1rm(ex("Pullups", "bodyweight", ["lats"]), [ref(ROW, 80)]),
		).toBeNull();
	});

	test("same equipment first, then the most recent", () => {
		const dbBench = ex("Dumbbell_Bench_Press", "dumbbell", ["chest"]);
		const both = estimateE1rm(INCLINE_DB, [
			ref(BENCH, 100, 9),
			ref(dbBench, 40, 1),
		]);
		expect(both?.fromId).toBe(dbBench.id);
		expect(both?.e1rm).toBeCloseTo((40 * 0.33 * START_FACTOR) / 0.4);
	});

	test("across equipment only along a listed pair, never machine to barbell", () => {
		const machine = ex("Machine_Bench_Press", "machine", ["chest"]);
		expect(estimateE1rm(machine, [ref(BENCH, 100)])?.e1rm).toBeCloseTo(
			100 * 0.85 * START_FACTOR,
		);
		expect(estimateE1rm(BENCH, [ref(machine, 100)])).toBeNull();
		expect(estimateE1rm(SQUAT, [ref(LEG_PRESS, 200)])).toBeNull();
	});

	test("custom exercises: estimated from a listed lift on their equipment, never a source", () => {
		const custom = (loadType: LoadType, name: string) =>
			ex(`custom-${name}`, loadType, ["chest"], "compound", name);
		const paused = custom("barbell", "Paused bench press");
		expect(estimateE1rm(paused, [ref(BENCH, 100)])?.e1rm).toBeCloseTo(
			100 * RATIOS.press_h.byLoad.barbell! * START_FACTOR,
		);
		const iso = custom("machine", "Iso-lateral chest press");
		expect(familyOf(iso)).toBe("press_h");
		expect(estimateE1rm(iso, [ref(BENCH, 100)])).toBeNull();
		const machine = ex("Machine_Bench_Press", "machine", ["chest"]);
		expect(estimateE1rm(iso, [ref(machine, 100)])?.e1rm).toBeCloseTo(
			(100 * RATIOS.press_h.byLoad.machine! * START_FACTOR) / 0.85,
		);
		// An unlisted lift's ratio is a guess: never divided by.
		expect(estimateE1rm(INCLINE_DB, [ref(paused, 80)])).toBeNull();
	});

	test("the factor never goes above 1; the load cap is the source's own", () => {
		const e = estimateE1rm(LEG_PRESS, [{ ...ref(SQUAT, 140), kg: 120 }]);
		expect(e?.factor).toBe(1);
		expect(e?.e1rm).toBe(140);
		expect(e?.maxKg).toBe(120);
		expect(
			estimateE1rm(INCLINE_DB, [{ ...ref(BENCH, 100), kg: 85 }])?.maxKg,
		).toBeCloseTo(85 * 0.33);
	});

	test("the review's cases come out with no estimate (the lightest load)", () => {
		const machine = (id: string) => ex(id, "machine", ["quadriceps"]);
		const deadlift = ex("Barbell_Deadlift", "barbell", ["lower back"]);
		const cases: [EstimateExercise, EstimateExercise][] = [
			[SQUAT, machine("Narrow_Stance_Leg_Press")],
			[SQUAT, machine("Smith_Machine_Leg_Press")],
			[
				deadlift,
				ex("custom-ht", "machine", ["glutes"], "compound", "Hip thrust maskin"),
			],
			[deadlift, ex("Barbell_Hip_Thrust", "barbell", ["glutes"])],
			[SQUAT, ex("Goblet_Squat", "dumbbell", ["quadriceps"])],
			[ex("One_Leg_Barbell_Squat", "barbell", ["quadriceps"]), SQUAT],
			[machine("Smith_Machine_Pistol_Squat"), SQUAT],
			[ex("Kneeling_Jump_Squat", "barbell", ["glutes"]), SQUAT],
			[FACE_PULL, LATERAL],
		];
		for (const [target, source] of cases)
			expect(estimateE1rm(target, [ref(source, 200)])).toBeNull();
		// One side at a time, jumps, Olympic lifts: excluded by name, English and Swedish.
		for (const name of [
			"Bulgarian split squat",
			"Single-leg RDL",
			"One-arm cable row",
			"Hang clean",
			"Push jerk",
			"Enbensknäböj",
			"Ryck",
		])
			expect(NO_ESTIMATE.test(name)).toBe(true);
		for (const name of ["Axeltryck", "Barbell Squat", "Seated Cable Rows"])
			expect(NO_ESTIMATE.test(name)).toBe(false);
	});

	test("transfer e1RMs accept up to 20 reps to failure", () => {
		expect(transferE1rm(14, 15)).toBeCloseTo(21);
		expect(transferE1rm(10, 15, 4)).toBeCloseTo(10 * (1 + 19 / 30));
		expect(transferE1rm(10, 18, 4)).toBeNull();
		expect(transferE1rm(0, 10)).toBeNull();
	});

	test("strength references: exposures, then last session, then e1RMs, then baselines", () => {
		const set = (kg: number, reps: number) => ({
			setType: "working",
			kg,
			reps,
			rir: null,
		});
		const refs = strengthRefs({
			exposures: {
				A: [
					{ at: 1, sets: [set(100, 5)] },
					{ at: 2, sets: [set(90, 5)] },
					{ at: 3, sets: [set(110, 5), { ...set(200, 1), setType: "warmup" }] },
				],
			},
			lastSessions: {
				A: { at: 9, sets: [set(10, 1)] },
				B: { at: 4, sets: [set(50, 10)] },
			},
			recentE1rms: { B: [1], C: [80, 90, 100] },
			baselines: { C: 1, D: 120 },
		});
		const by = Object.fromEntries(refs.map((r) => [r.exerciseId, r]));
		expect(by.A).toEqual({
			exerciseId: "A",
			e1rm: 100 * (1 + 5 / 30),
			at: 3,
			kg: 110,
		});
		expect(by.B.e1rm).toBeCloseTo(50 * (1 + 10 / 30));
		expect(by.B.kg).toBe(50);
		expect(by.C.e1rm).toBe(90);
		expect(by.C.kg).toBeUndefined();
		expect(by.D.e1rm).toBe(120);
	});
});

describe("property: an estimate never beats its source", () => {
	// Every listed lift as a source, every listed lift and an unlisted one per equipment as a
	// target, on every equipment pairing: the factor stays within the clamp, and for lifts of
	// the same family and equipment the prescribed load never tops the source's working load.
	const KIT: LoadType[] = ["barbell", "dumbbell", "machine", "cable"];
	let seed = 7;
	const rand = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	test("e1RM ≤ source e1RM × clamped factor; load ≤ source load", () => {
		let checked = 0;
		for (const [family, spec] of Object.entries(RATIOS)) {
			const ids = Object.keys(spec.ratios);
			for (const sId of ids)
				for (const tId of [...ids, `custom-${family}`])
					for (const sKit of KIT)
						for (const tKit of KIT) {
							const source = ex(sId, sKit, []);
							const target = ex(tId, tKit, []);
							// From the empty bar up: lighter loads aren't loggable on a barbell.
							const kg = 20 + Math.round(rand() * 150);
							const reps = 1 + Math.floor(rand() * 15);
							const e1rm = kg * (1 + reps / 30);
							const est = estimateE1rm(target, [{ ...ref(source, e1rm), kg }]);
							if (!est) continue;
							checked++;
							const t = RATIOS[family as keyof typeof RATIOS];
							const tRatio = t.ratios[tId] ?? t.byLoad[tKit] ?? 0;
							const clamp = Math.min(
								1,
								(START_FACTOR * tRatio) / spec.ratios[sId],
							);
							expect(est.factor).toBeLessThanOrEqual(1);
							expect(est.e1rm).toBeLessThanOrEqual(e1rm * clamp + 1e-9);
							if (sKit !== tKit) continue;
							for (const tReps of [3, 5, 8, 12, 15]) {
								const p = prescribe({
									now: 0,
									plan: {
										sets: 3,
										repMin: tReps,
										repMax: tReps,
										targetRir: 2,
										targetLoadKg: null,
										role: "accessory",
									},
									loadType: tKit,
									lowerBody: false,
									phase: "build",
									state: undefined,
									baselineE1rm: null,
									settings: DEFAULT_SETTINGS,
									estimate: {
										e1rm: est.e1rm,
										from: { id: sId, name: sId },
										fromE1rm: e1rm,
										factor: est.factor,
										maxKg: est.maxKg,
									},
								});
								for (const set of p.sets)
									expect(set.kg ?? 0).toBeLessThanOrEqual(kg);
							}
						}
		}
		expect(checked).toBeGreaterThan(100);
	});
});

describe("estimates in the prescription go through the same caps", () => {
	const input = (over: Partial<PrescribeInput> = {}): PrescribeInput => ({
		now: 0,
		plan: {
			sets: 3,
			repMin: 8,
			repMax: 12,
			targetRir: 2,
			targetLoadKg: null,
			role: "accessory",
		},
		loadType: "dumbbell",
		lowerBody: false,
		phase: "build",
		state: undefined,
		baselineE1rm: null,
		settings: DEFAULT_SETTINGS,
		estimate: {
			e1rm: 30,
			from: { id: BENCH.id, name: "Bench press" },
			fromE1rm: 100,
			factor: 0.3,
		},
		...over,
	});

	test("RPE 7 at most: at least 3 reps in reserve, rounded down", () => {
		const p = prescribe(input());
		expect(p.mode).toBe("calibrate");
		// 30 / (1 + 15/30) = 20 → 20 kg per dumbbell
		expect(p.sets).toEqual(Array(3).fill({ kg: 20, reps: 12 }));
		expect(p.reason).toMatchObject({ code: "estimate", rir: 3 });
		expect(p.text).toBe(
			"Estimate from Bench press (e1RM 100 kg × 0.30, per dumbbell): 12 reps at RIR 3, kept light. Your first session calibrates it.",
		);
	});

	test("ramp-in uses the ramp RIR, deloads take 95 % and RIR 3+", () => {
		const ramp = prescribe(
			input({ phase: "ramp_in", plan: { ...input().plan, targetRir: 4 } }),
		);
		expect(ramp.mode).toBe("ramp");
		expect(ramp.sets[0].kg).toBe(
			loadFromE1rm(30, 12, 4, "dumbbell", DEFAULT_SETTINGS),
		);
		const deload = prescribe(input({ phase: "deload" }));
		expect(deload.mode).toBe("deload");
		expect(deload.sets[0].kg).toBe(
			loadFromE1rm(30, 12, 3, "dumbbell", DEFAULT_SETTINGS, 0.95),
		);
	});

	test("low readiness trims an estimate like any other load", () => {
		const normal = prescribe(
			input({ estimate: { ...input().estimate!, e1rm: 60 } as never }),
		);
		const low = prescribe(
			input({
				estimate: { ...input().estimate!, e1rm: 60 } as never,
				readiness: "low",
			}),
		);
		expect(low.sets).toHaveLength(normal.sets.length - 1);
		expect(low.sets[0].kg).toBeLessThan(normal.sets[0].kg ?? 0);
	});

	test("a fixed load in the plan wins; history wins; no estimate, no load", () => {
		expect(
			prescribe(input({ plan: { ...input().plan, targetLoadKg: 14 } })).sets[0]
				.kg,
		).toBe(14);
		expect(prescribe(input({ estimate: null })).sets[0].kg).toBeNull();
		const withBaseline = prescribe(input({ baselineE1rm: 60 }));
		expect(withBaseline.reason.code).toBe("from_e1rm");
	});

	test("nothing related: the lightest load, and none for bodyweight", () => {
		const lightest = { e1rm: null, from: null } as const;
		expect(prescribe(input({ estimate: lightest })).sets[0].kg).toBe(2.5);
		expect(
			prescribe(input({ estimate: lightest, loadType: "barbell" })).sets[0].kg,
		).toBe(20);
		const bw = prescribe(input({ estimate: lightest, loadType: "bodyweight" }));
		expect(bw.sets[0].kg).toBeNull();
		expect(prescribe(input({ estimate: lightest })).reason).toMatchObject({
			code: "estimate",
			fromId: null,
		});
	});

	test("a coach draft can't fix a load on a lift with no history, estimate or not", () => {
		const v = validateDraft(
			{
				kind: "new_routine",
				name: "Push",
				exercises: [
					{
						exerciseId: INCLINE_DB.id,
						sets: 3,
						repMin: 8,
						repMax: 12,
						targetRir: 2,
						targetLoadKg: 20,
					},
				],
			},
			{
				plan: null,
				exercise: (id) =>
					id === INCLINE_DB.id
						? {
								...INCLINE_DB,
								primary: ["chest"],
								secondary: [],
								archived: false,
							}
						: undefined,
				lastTopKg: () => null,
				painFlags: [],
			},
		);
		expect(v.violations.map((x) => x.code)).toContain("load_no_history");
	});
});
