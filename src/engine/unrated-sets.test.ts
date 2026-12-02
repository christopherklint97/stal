// Unrated sets (no RPE/RIR logged) and the no-surprise rule: a session done exactly as
// prescribed never lowers the next load for the same rep target.
import { afterEach, describe, expect, test } from "bun:test";
import { setLocaleResolver } from "#/i18n/locale.ts";
import { comebackSpecs, SPINAL_MIN_RIR, TEMPLATES } from "./comeback.ts";
import { e1rm, effectiveRir, prescriptionE1rm } from "./e1rm.ts";
import {
	advanceLiftState,
	type Exposure,
	e1rmPoints,
	emptyLiftState,
	type LiftState,
	type PrescribeInput,
	type Prescription,
	prescribe,
} from "./progression.ts";
import { DEFAULT_SETTINGS, type LoadType } from "./settings.ts";

afterEach(() => setLocaleResolver(() => "en"));

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 30);

type Done = {
	kg: number | null;
	reps: number;
	rir?: number | null;
	targetReps?: number | null;
};

/** One session's sets on one lift, with what was planned. */
const exposure = (
	i: number,
	sets: Done[],
	plan: {
		repMin: number;
		repMax: number;
		targetRir: number | null;
		targetSets?: number;
		mode?: Exposure["mode"];
	},
): Exposure => ({
	sessionId: `s${i}`,
	at: T0 + i * 3 * DAY,
	mode: plan.mode ?? "ramp",
	targetSets: plan.targetSets ?? sets.length,
	repMin: plan.repMin,
	repMax: plan.repMax,
	targetRir: plan.targetRir,
	sets: sets.map((s) => ({
		setType: "working",
		kg: s.kg,
		reps: s.reps,
		rir: s.rir ?? null,
		targetReps: s.targetReps === undefined ? plan.repMax : s.targetReps,
		targetKg: null,
	})),
});

const fold = (xs: Exposure[]): LiftState =>
	xs.reduce(advanceLiftState, emptyLiftState());

const input = (
	state: LiftState | undefined,
	plan: Partial<PrescribeInput["plan"]> = {},
	over: Partial<PrescribeInput> = {},
): PrescribeInput => ({
	plan: {
		sets: 2,
		repMin: 10,
		repMax: 12,
		targetRir: 4,
		targetLoadKg: null,
		role: "accessory",
		...plan,
	},
	loadType: "dumbbell",
	lowerBody: false,
	phase: "ramp_in",
	loadMultiplier: 1,
	state,
	baselineE1rm: null,
	settings: DEFAULT_SETTINGS,
	...over,
});

const top = (p: Prescription) =>
	p.sets.reduce<number | null>(
		(m, s) => (s.kg == null ? m : Math.max(m ?? 0, s.kg)),
		null,
	);

describe("effective RIR for unrated sets", () => {
	const target = { rir: 4, reps: 8 };
	test("a logged rating wins", () => {
		expect(effectiveRir({ reps: 8, rir: 1 }, target)).toEqual({
			rir: 1,
			source: "logged",
		});
	});
	test("target reps hit: the planned RIR, at most 4", () => {
		expect(effectiveRir({ reps: 8, rir: null }, target)).toEqual({
			rir: 4,
			source: "assumed_met",
		});
		expect(effectiveRir({ reps: 8, rir: null }, { rir: 6, reps: 8 }).rir).toBe(
			4,
		);
	});
	test("never pushes reps + RIR past Epley's range", () => {
		expect(
			effectiveRir({ reps: 10, rir: null }, { rir: 4, reps: 10 }).rir,
		).toBe(2);
		expect(
			effectiveRir({ reps: 15, rir: null }, { rir: 4, reps: 15 }).rir,
		).toBe(0);
	});
	test("reps short of the target: RIR 0", () => {
		expect(effectiveRir({ reps: 6, rir: null }, target)).toEqual({
			rir: 0,
			source: "assumed_missed",
		});
	});
	test("no target: plain Epley as before", () => {
		expect(
			effectiveRir({ reps: 8, rir: null }, { rir: null, reps: 8 }),
		).toEqual({ rir: null, source: "none" });
	});
});

describe("the owner's Upper 1 (ramp-in week 1, nothing rated)", () => {
	// Hammer curls 2 × 16 kg × 12 at target RIR 4, both sets at the target reps.
	const curls = fold([
		exposure(
			1,
			[
				{ kg: 16, reps: 12 },
				{ kg: 16, reps: 12 },
			],
			{ repMin: 10, repMax: 12, targetRir: 4 },
		),
	]);

	test("hammer curls hold 16 kg × 12 in ramp week 2, and say why", () => {
		const p = prescribe(input(curls));
		expect(p.sets).toEqual([
			{ kg: 16, reps: 12 },
			{ kg: 16, reps: 12 },
		]);
		expect(p.text).toBe(
			"Ramp-in: 12 reps at RIR 4 · No effort rating: assumed about 4 reps in reserve as planned · kept at 16 kg: every set done as planned last time",
		);
	});

	test("ramp week 3 (RIR 3) holds or progresses", () => {
		const p = prescribe(input(curls, { targetRir: 3 }));
		expect(top(p)).toBeGreaterThanOrEqual(16);
	});

	test("bench 50 × 8 → 10 reps next time: lighter, and the reason says so", () => {
		const bench = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8 },
					{ kg: 50, reps: 8 },
				],
				{ repMin: 5, repMax: 8, targetRir: 4 },
			),
		]);
		const plan = { repMin: 6, repMax: 10, role: "main" as const };
		const p = prescribe(input(bench, plan, { loadType: "barbell" }));
		// Read at RIR 4: 50 × (1 + 12/30) = 70; 10 reps at RIR 4 → 47.7 → 47.5 (was 42.5).
		expect(p.sets[0]).toEqual({ kg: 47.5, reps: 10 });
		expect(p.text).toBe(
			"Ramp-in: 10 reps at RIR 4 from e1RM 70 kg · No effort rating: assumed about 4 reps in reserve as planned · More reps next time (10 vs 8), so slightly lighter",
		);
		setLocaleResolver(() => "sv");
		expect(prescribe(input(bench, plan, { loadType: "barbell" })).text).toBe(
			"Upptrappning: 10 reps på RIR 4 utifrån e1RM 70 kg · Ingen ansträngning angiven: räknade med ungefär 4 reps kvar enligt planen · Fler reps nästa gång (10 mot 8), därför lite lättare",
		);
	});

	test("15-rep sets past Epley's range still get a load: last time's", () => {
		const raises = fold([
			exposure(
				1,
				[
					{ kg: 14, reps: 15 },
					{ kg: 14, reps: 15 },
				],
				{ repMin: 12, repMax: 15, targetRir: 4 },
			),
		]);
		const p = prescribe(input(raises, { repMin: 12, repMax: 15 }));
		expect(p.sets).toEqual([
			{ kg: 14, reps: 15 },
			{ kg: 14, reps: 15 },
		]);
	});
});

describe("estimates stay honest", () => {
	test("a rated set at RIR 0 still drives the estimate as before", () => {
		const s = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8, rir: 0 },
					{ kg: 50, reps: 8, rir: 0 },
				],
				{ repMin: 5, repMax: 8, targetRir: 4 },
			),
		]);
		expect(e1rmPoints(s)[0].e1rm).toBeCloseTo(63.3, 1);
		// Much harder than planned: no hold, the e1RM sets the load (8 at RIR 4 → 45).
		const p = prescribe(
			input(s, { repMin: 5, repMax: 8 }, { loadType: "barbell" }),
		);
		expect(p.sets[0]).toEqual({ kg: 45, reps: 8 });
		expect(p.reason.notes).toBeUndefined();
	});

	test("a missed-reps set doesn't inflate the estimate or hold the load", () => {
		const s = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 8 },
					{ kg: 50, reps: 6 },
				],
				{ repMin: 8, repMax: 8, targetRir: 4 },
			),
		]);
		// Best set: 8 reps at the assumed RIR 4 = 70. The missed set reads as plain Epley: 60.
		expect(e1rmPoints(s)[0].e1rm).toBe(70);
		const missed = fold([
			exposure(
				1,
				[
					{ kg: 50, reps: 6 },
					{ kg: 50, reps: 6 },
				],
				{ repMin: 8, repMax: 8, targetRir: 4 },
			),
		]);
		expect(e1rmPoints(missed)[0].e1rm).toBe(e1rm(50, 6) as number);
		const p = prescribe(
			input(missed, { repMin: 8, repMax: 8 }, { loadType: "barbell" }),
		);
		// 60 → 8 at RIR 4 → 42.9 → 42.5; not held, since the sets fell short.
		expect(p.sets[0].kg).toBe(42.5);
		expect(p.text).toContain(
			"No effort rating and reps short: assumed close to failure",
		);
	});

	test("without a target RIR, unrated sets read as plain Epley", () => {
		const s = fold([
			exposure(1, [{ kg: 50, reps: 8 }], {
				repMin: 8,
				repMax: 8,
				targetRir: null,
			}),
		]);
		expect(e1rmPoints(s)[0].e1rm).toBe(Math.round(e1rm(50, 8)! * 10) / 10);
	});
});

describe("rated or high-rep sets past Epley's range (reps + RIR > 12)", () => {
	// [kg, reps, rated RIR, plan]: a 12-rep set rated Hard (1) or Easy (4), and 15-rep sets.
	const cases: [string, number, number, number | null, number, number][] = [
		["12 reps, rated Hard (RIR 1)", 16, 12, 1, 10, 12],
		["12 reps, rated Easy (RIR 4)", 16, 12, 4, 10, 12],
		["15 reps, rated Hard (RIR 1)", 14, 15, 1, 12, 15],
		["15 reps, rated Easy (RIR 4)", 14, 15, 4, 12, 15],
		["15 reps, unrated", 14, 15, null, 12, 15],
	];
	for (const [name, kg, reps, rir, repMin, repMax] of cases)
		for (const phase of ["ramp_in", "build"] as const)
			for (const targetRir of [1, 2, 4])
				test(`${name}, ${phase}, next at RIR ${targetRir}`, () => {
					const state = fold([
						exposure(
							1,
							[
								{ kg, reps, rir },
								{ kg, reps, rir },
							],
							{ repMin, repMax, targetRir: rir ?? 4 },
						),
					]);
					const p = prescribe(
						input(state, { repMin, repMax, targetRir }, { phase }),
					);
					// A load, never "pick a weight".
					expect(p.text).not.toContain("pick a weight");
					const next = top(p);
					expect(next).not.toBeNull();
					expect(next ?? 0).toBeGreaterThan(0);
					// Never above what was done for the same reps at the same (or an easier) effort.
					if (rir != null && targetRir >= rir && p.sets[0].reps >= reps)
						expect(next ?? 0).toBeLessThanOrEqual(kg);
				});

	test("the cap is for prescribing only: stored values and trends stay honest", () => {
		// Stored e1RM / PRs (e1rm) give nothing past the cap; the prescription reads the cap.
		expect(e1rm(16, 12, 1)).toBeNull();
		expect(e1rm(14, 15, null)).toBeNull();
		// 16 × (1 + 12/30) = 22.4
		expect(prescriptionE1rm(16, 12, 1)).toBeCloseTo(22.4, 5);
		expect(prescriptionE1rm(14, 15, 4)).toBeCloseTo(19.6, 5);
		// Within the range it's plain Epley with the RIR.
		expect(prescriptionE1rm(50, 8, 2)).toBe(e1rm(50, 8, 2));
		const state = fold([
			exposure(1, [{ kg: 14, reps: 15, rir: 2 }], {
				repMin: 12,
				repMax: 15,
				targetRir: 2,
			}),
		]);
		// Plateau and trend checks: no point past the cap (reps progress there isn't a plateau).
		expect(e1rmPoints(state)).toEqual([]);
		expect(e1rmPoints(state, true).map((x) => x.e1rm)).toEqual([19.6]);
	});
});

describe("safety rules still cut", () => {
	const row = fold([
		exposure(
			1,
			[
				{ kg: 40, reps: 10 },
				{ kg: 40, reps: 10 },
			],
			{ repMin: 6, repMax: 10, targetRir: 4 },
		),
	]);
	const plan = { repMin: 6, repMax: 10, role: "secondary" as const };
	const over = { loadType: "barbell" as const };

	test("held at the load just done, then low readiness takes 5 % and a set", () => {
		expect(prescribe(input(row, plan, over)).sets[0].kg).toBe(40);
		const low = prescribe(input(row, plan, { ...over, readiness: "low" }));
		expect(low.sets).toEqual([{ kg: 37.5, reps: 10 }]);
	});

	test("a planned deload still drops to 95 %", () => {
		const p = prescribe(input(row, plan, { ...over, phase: "deload" }));
		expect(p.mode).toBe("deload");
		expect(p.sets[0].kg).toBe(37.5);
	});

	test("a reactive deload still drops", () => {
		const p = prescribe(
			input(row, plan, { ...over, phase: "build", reactiveDeload: true }),
		);
		expect(p.mode).toBe("deload");
		expect(p.sets[0].kg).toBeLessThan(40);
	});

	test("a plan that eases the target RIR isn't held", () => {
		const p = prescribe(input(row, { ...plan, targetRir: 5 }, over));
		expect(p.sets[0].kg).toBeLessThan(40);
	});
});

describe("property: done as prescribed, unrated → never lighter for the same reps", () => {
	const kinds = new Set<string>();
	for (const days of [3, 4, 5, 6] as const)
		for (const s of TEMPLATES[days])
			for (const slot of s.slots) {
				if (slot.loadType === "bodyweight" || slot.loadType === "band")
					continue;
				const key = `${slot.reps.join("-")}|${slot.role}|${slot.loadType}|${Boolean(slot.isolation)}|${Boolean(slot.spinal)}`;
				if (kinds.has(key)) continue;
				kinds.add(key);
				for (const ramp of [2, 3] as const)
					for (const startKg of [10, 22.5, 40, 61.5, 100])
						for (const baseline of [null, startKg * 1.3])
							test(`${key} ramp ${ramp} start ${startKg} baseline ${baseline}`, () => {
								simulate({
									reps: slot.reps,
									role: slot.role,
									loadType: slot.loadType,
									isolation: Boolean(slot.isolation),
									spinal: Boolean(slot.spinal),
									ramp,
									startKg,
									baseline,
								});
							});
			}

	function simulate(o: {
		reps: [number, number];
		role: "main" | "secondary" | "accessory";
		loadType: LoadType;
		isolation: boolean;
		spinal: boolean;
		ramp: 2 | 3;
		startKg: number;
		baseline: number | null;
	}) {
		let state = emptyLiftState();
		let prev: { kg: number; reps: number } | null = null;
		let i = 0;
		// Ramp-in and the build, twice a week; the deload week intends a cut and is left out.
		const weeks = comebackSpecs(o.ramp).filter((w) => w.phase !== "deload");
		for (const w of weeks)
			for (let session = 0; session < 2; session++) {
				const raw = o.isolation ? w.rirIsolation : w.rirCompound;
				const rir = o.spinal ? Math.max(SPINAL_MIN_RIR, raw) : raw;
				const plan = {
					sets: w.phase === "ramp_in" ? 2 : 3,
					repMin: o.reps[0],
					repMax: o.reps[1],
					targetRir: rir,
					targetLoadKg: null,
					role: o.role,
				};
				const p = prescribe(
					input(state, plan, {
						loadType: o.loadType,
						phase: w.phase,
						loadMultiplier: w.loadMultiplier,
						baselineE1rm: o.baseline,
						lowerBody: o.spinal,
					}),
				);
				const kg: number = top(p) ?? prev?.kg ?? o.startKg;
				const reps = p.sets[0].reps;
				if (prev && reps <= prev.reps)
					expect({ week: w.week, session, kg }).toEqual({
						week: w.week,
						session,
						kg: Math.max(kg, prev.kg),
					});
				// Done exactly as prescribed, nothing rated.
				i++;
				state = advanceLiftState(
					state,
					exposure(
						i,
						p.sets.map((s) => ({
							kg: s.kg ?? kg,
							reps: s.reps,
							targetReps: s.reps,
						})),
						{
							repMin: plan.repMin,
							repMax: plan.repMax,
							targetRir: rir,
							targetSets: p.sets.length,
							mode: p.mode,
						},
					),
				);
				prev = { kg, reps };
			}
	}
});
