import { describe, expect, test } from "bun:test";
import exercises from "../../vendor/free-exercise-db/exercises.json" with {
	type: "json",
};
import {
	ARM_GROUPS,
	BUILD_TARGETS,
	type ComebackInput,
	detrainFactor,
	distribute,
	generateComeback,
	MAJOR_GROUPS,
	plannedRest,
	restFor,
	sessionGroupSets,
	TEMPLATES,
	weeklyGroupSets,
} from "./comeback.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";

const input = (over: Partial<ComebackInput> = {}): ComebackInput => ({
	daysPerWeek: 4,
	rampWeeks: 3,
	monthsOff: 4,
	startDate: "2026-12-07",
	baselines: {},
	...over,
});
const gen = (over: Partial<ComebackInput> = {}) =>
	generateComeback(input(over), DEFAULT_SETTINGS);

describe("distribute", () => {
	test("even shares, remainder to main lifts first", () => {
		const slots = [
			{ role: "accessory" },
			{ role: "main" },
			{ role: "secondary" },
		] as const;
		expect(distribute(10, slots)).toEqual([3, 4, 3]);
		expect(distribute(11, slots)).toEqual([3, 4, 4]);
		expect(distribute(2, slots)).toEqual([0, 1, 1]);
		expect(distribute(0, slots)).toEqual([0, 0, 0]);
		expect(distribute(20, [{ role: "main" }])).toEqual([5]);
	});
});

describe("generateComeback", () => {
	test("splits by days per week (02 §1.3)", () => {
		expect(
			gen({ daysPerWeek: 3 }).weeks[0].sessions.map((s) => s.title),
		).toEqual(["Full body A", "Full body B", "Full body C"]);
		expect(
			gen({ daysPerWeek: 4 }).weeks[0].sessions.map((s) => s.title),
		).toEqual(["Upper 1", "Lower 1", "Upper 2", "Lower 2"]);
		expect(gen({ daysPerWeek: 5 }).weeks[0].sessions).toHaveLength(5);
		expect(gen({ daysPerWeek: 6 }).weeks[0].sessions).toHaveLength(6);
		expect(gen({ daysPerWeek: 2 }).daysPerWeek).toBe(3);
		expect(gen({ daysPerWeek: 7 }).daysPerWeek).toBe(6);
	});

	test("every template only uses exercises in the vendored library", () => {
		const ids = new Set((exercises as { id: string }[]).map((e) => e.id));
		for (const t of Object.values(TEMPLATES))
			for (const s of t)
				for (const slot of s.slots) expect(ids.has(slot.ex)).toBe(true);
	});

	test("phases: ramp-in, 4 build weeks, deload", () => {
		const three = gen({ rampWeeks: 3 });
		expect(three.weeks.map((w) => w.phase)).toEqual([
			"ramp_in",
			"ramp_in",
			"ramp_in",
			"build",
			"build",
			"build",
			"build",
			"deload",
		]);
		expect(
			three.mesocycles.map((m) => [m.phase, m.startWeek, m.weeks]),
		).toEqual([
			["ramp_in", 1, 3],
			["build", 4, 4],
			["deload", 8, 1],
		]);
		expect(gen({ rampWeeks: 2 }).weeks).toHaveLength(7);
	});

	for (const days of [3, 4, 5, 6]) {
		test(`${days} days: ramp-in starts near half volume and rises to 10–12 sets per muscle`, () => {
			const plan = gen({ daysPerWeek: days });
			const direct = (w: number) => {
				const out: Record<string, number> = {};
				for (const s of plan.weeks[w].sessions)
					for (const e of s.exercises)
						out[e.group] = (out[e.group] ?? 0) + e.sets;
				return out;
			};
			const first = direct(0);
			for (const g of MAJOR_GROUPS) {
				// week 1 ≈ 50 % of the first build week (02 §2.4)
				expect(first[g]).toBe(5);
				expect(direct(1)[g]).toBe(7);
				expect(direct(2)[g]).toBe(8);
				// build weeks hit the targets exactly: 10, 10, 12, 12
				expect([3, 4, 5, 6].map((w) => direct(w)[g])).toEqual([
					...BUILD_TARGETS[g],
				]);
				// deload: half the last build week (02 §2.4)
				expect(direct(7)[g]).toBe(6);
			}
			// arms land in 10–14 once pressing and pulling count half (fractional, 02 §1.2)
			for (const w of [3, 4, 5, 6]) {
				const frac = weeklyGroupSets(plan.weeks[w]);
				for (const g of ARM_GROUPS) {
					expect(frac[g]).toBeGreaterThanOrEqual(10);
					expect(frac[g]).toBeLessThanOrEqual(14);
				}
			}
		});

		test(`${days} days: no session has more than 8 direct sets for one muscle (02 §1.3)`, () => {
			for (const w of gen({ daysPerWeek: days }).weeks)
				for (const s of w.sessions)
					for (const n of Object.values(sessionGroupSets(s)))
						expect(n).toBeLessThanOrEqual(8);
		});
	}

	test("ramp-in effort is RPE 6–7 (3–4 RIR); squats and deadlifts never below 2 RIR", () => {
		const plan = gen();
		for (const w of plan.weeks) {
			for (const s of w.sessions)
				for (const e of s.exercises) {
					if (w.phase === "ramp_in") {
						expect(e.targetRir).toBeGreaterThanOrEqual(3);
						expect(e.targetRir).toBeLessThanOrEqual(4);
					}
					if (
						["Barbell_Squat", "Barbell_Deadlift", "Romanian_Deadlift"].includes(
							e.exerciseId,
						)
					)
						expect(e.targetRir).toBeGreaterThanOrEqual(2);
					if (w.phase === "deload")
						expect(e.targetRir).toBeGreaterThanOrEqual(3);
				}
		}
		expect(plan.weeks[0].sessions[0].exercises[0].targetRir).toBe(4);
	});

	test("main lifts are first, warm up, and rest 3 minutes (02 §1.4)", () => {
		const s = gen().weeks[3].sessions[0];
		expect(s.exercises[0]).toMatchObject({
			role: "main",
			warmup: true,
			restSeconds: 180,
			exerciseId: "Barbell_Bench_Press_-_Medium_Grip",
		});
		const iso = s.exercises.find((e) => e.isolation);
		expect(iso?.restSeconds).toBe(90);
		expect(iso?.warmup).toBe(false);
	});

	test("ramp-in weeks rest shorter: 2 min, 1½ min, 1 min for isolation", () => {
		const plan = gen();
		const rests = (w: number) =>
			plan.weeks[w].sessions.flatMap((s) =>
				s.exercises.map((e) => [e.role, Boolean(e.isolation), e.restSeconds]),
			);
		for (const w of [0, 1, 2]) {
			expect(plan.weeks[w].phase).toBe("ramp_in");
			for (const [role, iso, rest] of rests(w))
				expect(rest).toBe(
					role === "main" ? 120 : role === "secondary" ? 90 : iso ? 60 : 90,
				);
		}
		// Build and deload weeks get the normal rests; compound accessories as other compounds.
		const later = plan.weeks.filter((w) => w.phase !== "ramp_in");
		expect(later.length).toBeGreaterThan(0);
		for (const w of later)
			for (const e of w.sessions.flatMap((s) => s.exercises))
				expect(e.restSeconds).toBe(
					e.role === "main"
						? 180
						: e.role === "secondary"
							? 150
							: e.isolation
								? 90
								: 150,
				);
	});

	test("ramp-in rests never exceed the lifter's own rest for the role", () => {
		const short = {
			...DEFAULT_SETTINGS,
			rest: { main: 100, secondary: 75, accessory: 45 },
		};
		expect(restFor("main", false, "ramp_in", short)).toBe(100);
		expect(restFor("secondary", false, "ramp_in", short)).toBe(75);
		expect(restFor("accessory", true, "ramp_in", short)).toBe(45);
		expect(restFor("accessory", false, "ramp_in", short)).toBe(75);
		expect(restFor("accessory", false, "build", short)).toBe(75);
		expect(restFor("main", false, "build", short)).toBe(100);
		expect(restFor("main", false, "deload", DEFAULT_SETTINGS)).toBe(180);
	});

	test("a stored programme gets ramp-in rests in its ramp-in weeks; edits by hand stay", () => {
		const item = (
			exerciseId: string,
			role: "main" | "secondary" | "accessory",
			restSeconds: number,
		) => ({
			exerciseId,
			role,
			restSeconds,
		});
		const r = (i: ReturnType<typeof item>, mechanic?: string) =>
			plannedRest(i, "ramp_in", DEFAULT_SETTINGS, mechanic);
		// The normal rests a programme generated before this change holds.
		expect(r(item("Barbell_Squat", "main", 180))).toBe(120);
		expect(r(item("Barbell_Deadlift", "secondary", 150))).toBe(90);
		expect(r(item("Leg_Extensions", "accessory", 90), "isolation")).toBe(60);
		expect(r(item("Dumbbell_Lunges", "accessory", 120), "compound")).toBe(90);
		// Set by hand: kept.
		expect(r(item("Barbell_Squat", "main", 240))).toBe(240);
		expect(r(item("Barbell_Squat", "main", 150))).toBe(150);
		// Already ramp-in rests: unchanged (idempotent).
		expect(r(item("Barbell_Squat", "main", 120))).toBe(120);
		expect(r(item("Leg_Extensions", "accessory", 60), "isolation")).toBe(60);
	});

	test("the rest settings reach every phase; a rest set by hand stays", () => {
		const own = {
			...DEFAULT_SETTINGS,
			rest: { main: 200, secondary: 100, accessory: 45 },
		};
		const rest = (
			exerciseId: string,
			role: "main" | "secondary" | "accessory",
			restSeconds: number,
			phase: "ramp_in" | "build" | "deload" | null,
			before?: typeof own,
		) =>
			plannedRest(
				{ exerciseId, role, restSeconds },
				phase,
				own,
				"compound",
				before,
			);
		for (const phase of ["build", "deload"] as const) {
			// Stored with the default rests.
			expect(rest("Barbell_Squat", "main", 180, phase)).toBe(200);
			expect(rest("Barbell_Deadlift", "secondary", 150, phase)).toBe(100);
			expect(rest("Leg_Extensions", "accessory", 90, phase)).toBe(45);
			// Compound accessories: other compounds' rest, also when stored with the old 2 min.
			expect(rest("Dumbbell_Lunges", "accessory", 120, phase)).toBe(100);
			expect(rest("Dumbbell_Lunges", "accessory", 150, phase)).toBe(100);
			// Set by hand.
			expect(rest("Barbell_Squat", "main", 240, phase)).toBe(240);
			// Stored with earlier settings: only known when they are given.
			const before = {
				...own,
				rest: { main: 240, secondary: 80, accessory: 30 },
			};
			expect(rest("Barbell_Squat", "main", 240, phase, before)).toBe(200);
		}
		expect(rest("Barbell_Squat", "main", 120, "ramp_in")).toBe(120);
		expect(rest("Leg_Extensions", "accessory", 60, "ramp_in")).toBe(45);
		// Outside a programme nothing changes.
		expect(rest("Barbell_Squat", "main", 180, null)).toBe(180);
	});

	test("starting loads: recent best, reduced for the layoff, at the week's RIR", () => {
		const plan = gen({
			monthsOff: 4,
			baselines: { squat: { weightKg: 180, reps: 5 } },
		});
		// 180 × (1 + 5/30) = 210 e1RM then; × 0.90 for 4 months = 189
		expect(detrainFactor(4)).toBeCloseTo(0.9, 6);
		expect(plan.startE1rm.squat).toBeCloseTo(189, 6);
		const squat = plan.weeks[0].sessions[1].exercises[0];
		expect(squat.exerciseId).toBe("Barbell_Squat");
		// 8 reps at RIR 4 = 12 to failure: 189 / 1.4 = 135 → 135 kg
		expect(squat.startLoadKg).toBe(135);
		// no baseline → calibrate
		const bench = plan.weeks[0].sessions[0].exercises[0];
		expect(bench.startLoadKg).toBeNull();
		// deload uses 95 % load
		const deloadSquat = plan.weeks[7].sessions[1].exercises[0];
		expect(deloadSquat.startLoadKg).toBeLessThan(squat.startLoadKg as number);
	});

	test("the layoff factor is bounded", () => {
		expect(detrainFactor(0)).toBe(0.95);
		expect(detrainFactor(24)).toBe(0.8);
	});

	test("deterministic: the same input gives the same plan", () => {
		expect(JSON.stringify(gen())).toBe(JSON.stringify(gen()));
	});

	test("the rationale cites the research sections", () => {
		const text = gen().rationale.join(" ");
		for (const ref of ["02 §1.2", "02 §1.3", "02 §2.4", "02 §1.4"])
			expect(text).toContain(ref);
	});
});
