import { describe, expect, test } from "bun:test";
import { loadFromE1rm } from "./comeback.ts";
import {
	type EstimateExercise,
	estimateE1rm,
	familyOf,
	LINK_FACTOR,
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
const DB_ROW = ex("One-Arm_Dumbbell_Row", "dumbbell", ["middle back"]);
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
		expect(custom("Rear delt fly", ["shoulders"], "isolation")).toBe("raise");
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
		expect(e?.linked).toBe(false);
		expect(e?.e1rm).toBeCloseTo(100 * 0.33 * START_FACTOR);
	});

	test("front squat from back squat, dumbbell row from barbell row", () => {
		expect(estimateE1rm(FRONT_SQUAT, [ref(SQUAT, 140)])?.e1rm).toBeCloseTo(
			140 * 0.8 * START_FACTOR,
		);
		expect(estimateE1rm(DB_ROW, [ref(ROW, 80)])?.e1rm).toBeCloseTo(
			80 * 0.45 * START_FACTOR,
		);
	});

	test("a linked family costs a further discount", () => {
		const e = estimateE1rm(OHP, [ref(BENCH, 100)]);
		expect(e?.linked).toBe(true);
		expect(e?.e1rm).toBeCloseTo(100 * 0.65 * START_FACTOR * LINK_FACTOR);
	});

	test("same family beats a more recent linked lift; then same equipment", () => {
		const e = estimateE1rm(INCLINE_DB, [ref(BENCH, 100, 1), ref(ROW, 90, 9)]);
		expect(e?.fromId).toBe(BENCH.id);
		const dbBench = ex("Dumbbell_Bench_Press", "dumbbell", ["chest"]);
		const both = estimateE1rm(INCLINE_DB, [
			ref(BENCH, 100, 9),
			ref(dbBench, 40, 1),
		]);
		expect(both?.fromId).toBe(dbBench.id);
		expect(both?.e1rm).toBeCloseTo((40 * 0.33 * START_FACTOR) / 0.4);
	});

	test("custom exercises estimate from their pattern and equipment", () => {
		const custom = ex(
			"custom-1",
			"machine",
			["chest"],
			"compound",
			"Iso-lateral chest press",
		);
		const e = estimateE1rm(custom, [ref(BENCH, 100)]);
		expect(e?.e1rm).toBeCloseTo(
			100 * RATIOS.press_h.byLoad.machine! * START_FACTOR,
		);
		// ...and serve as a source for listed lifts.
		const back = estimateE1rm(INCLINE_DB, [ref(custom, 80)]);
		expect(back?.e1rm).toBeCloseTo(
			(80 * 0.33 * START_FACTOR) / RATIOS.press_h.byLoad.machine!,
		);
	});

	test("isolation lifts never feed compounds; unrelated lifts give nothing", () => {
		expect(estimateE1rm(BENCH, [ref(PUSHDOWN, 40)])).toBeNull();
		expect(estimateE1rm(SQUAT, [ref(BENCH, 100)])).toBeNull();
		expect(
			estimateE1rm(ex("Pullups", "bodyweight", ["lats"]), [ref(ROW, 80)]),
		).toBeNull();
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
		expect(by.A).toEqual({ exerciseId: "A", e1rm: 100 * (1 + 5 / 30), at: 3 });
		expect(by.B.e1rm).toBeCloseTo(50 * (1 + 10 / 30));
		expect(by.C.e1rm).toBe(90);
		expect(by.D.e1rm).toBe(120);
	});
});

describe("estimates in the prescription go through the same caps", () => {
	const input = (over: Partial<PrescribeInput> = {}): PrescribeInput => ({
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
