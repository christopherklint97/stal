// Trends, deload signals, volume, blocks, plateau fixes and the weekly review.
import { describe, expect, test } from "bun:test";
import { blockSpecs, comebackEndTargets, nextTargets } from "./block.ts";
import { deloadCheck, missedReps, repDropoff } from "./fatigue.ts";
import { nextRepRange, plateauFixes } from "./plateau.ts";
import {
	advanceLiftState,
	type Exposure,
	emptyLiftState,
} from "./progression.ts";
import { reviewFacts } from "./review.ts";
import { isFalling, isFlat, liftTrend, plateauCheck } from "./trend.ts";
import { adjustTarget, hardSetsByGroup, heatLevel } from "./volume.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30);

const series = (weeks: number, perWeek: number, start: number, pctWk: number) =>
	Array.from({ length: weeks * perWeek }, (_, i) => ({
		at: NOW - (weeks * 7 - (i * 7) / perWeek) * DAY + DAY,
		e1rm: start * (1 + (pctWk / 100) * ((i / perWeek) | 0)),
	}));

describe("trend and plateau", () => {
	test("rising e1RM has a positive slope and is not a plateau", () => {
		const pts = series(6, 2, 100, 1.5);
		const t = liftTrend(pts, NOW);
		expect(t.slopePctWk).toBeGreaterThan(1);
		expect(
			plateauCheck({ points: pts, now: NOW, deloadAts: [], adherence: 1 })
				.plateau,
		).toBe(false);
	});

	test("flat for 6 weeks with enough sessions is a plateau", () => {
		const pts = series(6, 2, 100, 0);
		expect(
			plateauCheck({ points: pts, now: NOW, deloadAts: [], adherence: 0.9 }),
		).toMatchObject({ plateau: true });
	});

	test("a deload in the window or poor adherence means wait", () => {
		const pts = series(6, 2, 100, 0);
		expect(
			plateauCheck({
				points: pts,
				now: NOW,
				deloadAts: [NOW - 10 * DAY],
				adherence: 1,
			}).because,
		).toBe("deload_in_window");
		expect(
			plateauCheck({ points: pts, now: NOW, deloadAts: [], adherence: 0.5 })
				.because,
		).toBe("low_adherence");
		expect(
			plateauCheck({
				points: pts.slice(-4),
				now: NOW,
				deloadAts: [],
				adherence: 1,
			}).because,
		).toBe("too_few_sessions");
	});

	const at = (...points: [daysAgo: number, e1rm: number][]) =>
		points.map(([d, e1rm]) => ({ at: NOW - d * DAY, e1rm }));

	test("a heavy day between light ones counts: the lift went up", () => {
		const t = liftTrend(at([26, 70], [20, 70], [13, 84], [2, 70]), NOW);
		expect(t.current).toBe(84);
		expect(t.slopePctWk).toBeGreaterThan(1);
		expect(isFlat(t)).toBe(false);
	});

	test("heavy and light days that never go up are still flat", () => {
		const pts = at(
			[40, 84],
			[36, 70],
			[33, 84],
			[29, 70],
			[26, 84],
			[19, 70],
			[12, 84],
			[5, 70],
		);
		expect(liftTrend(pts, NOW)).toMatchObject({ slopePctWk: 0, current: 84 });
		expect(
			plateauCheck({ points: pts, now: NOW, deloadAts: [], adherence: 1 })
				.plateau,
		).toBe(true);
	});

	/** Two sessions a week; the e1RM by weeks ago (5 = the first week). */
	const weekly = (e1rm: (weeksAgo: number) => number) =>
		[5, 4, 3, 2, 1, 0].flatMap((w) =>
			at([w * 7 + 5, e1rm(w)], [w * 7 + 2, e1rm(w)]),
		);

	test("a falling lift is falling, not just flat", () => {
		const pts = series(6, 2, 100, -2);
		expect(liftTrend(pts, NOW).slopePctWk).toBeLessThan(-1);
		expect(isFlat(liftTrend(pts, NOW))).toBe(true);
		expect(isFalling(pts, NOW)).toBe(true);
	});

	test("a drop shows before the old best is three weeks old", () => {
		expect(
			isFalling(
				weekly((w) => (w < 2 ? 94 : 100)),
				NOW,
			),
		).toBe(true);
		const slow = weekly((w) => 100 - 1.5 * Math.max(0, 4 - w));
		expect(isFalling(slow, NOW)).toBe(true);
		expect(
			isFalling(
				weekly(() => 100),
				NOW,
			),
		).toBe(false);
		expect(
			isFalling(
				weekly((w) => 100 - w),
				NOW,
			),
		).toBe(false);
	});

	test("one very good day is no lost level afterwards", () => {
		const pts = weekly(() => 100).map((p, i) =>
			i === 4 ? { ...p, e1rm: 108 } : p,
		);
		expect(liftTrend(pts, NOW)).toMatchObject({ slopePctWk: 0, current: 100 });
		expect(isFalling(pts, NOW)).toBe(false);
	});
});

const exp = (
	i: number,
	kg: number,
	reps: number[],
	target = 5,
	rir = 2,
): Exposure => ({
	sessionId: `s${i}`,
	at: NOW - (20 - i) * DAY,
	mode: "lp",
	targetSets: reps.length,
	repMin: target,
	repMax: target,
	targetRir: 2,
	sets: reps.map((r) => ({
		setType: "normal",
		kg,
		reps: r,
		rir,
		targetReps: target,
		targetKg: kg,
	})),
});
const state = (...xs: Exposure[]) =>
	xs.reduce(advanceLiftState, emptyLiftState());

describe("reactive deload", () => {
	const missing = state(exp(18, 100, [5, 4, 3]));
	const dropping = state(exp(10, 90, [8, 8], 8, 2), exp(18, 90, [6, 6], 8, 1));

	test("fewer reps because the plan asked for fewer is no drop-off", () => {
		const asPlanned = state(
			exp(10, 50, [10, 10, 10], 10, 4),
			exp(18, 50, [8, 8, 8], 8, 4),
		);
		expect(repDropoff(asPlanned, NOW)).toBe(false);
		// The same change with a set short of its 8 is one.
		const short = state(
			exp(10, 50, [10, 10, 10], 10, 4),
			exp(18, 50, [8, 8, 7], 8, 4),
		);
		expect(repDropoff(short, NOW)).toBe(true);
		// So are the planned reps when they took everything (planned: 2 in reserve).
		const allOut = state(
			exp(10, 50, [10, 10, 10], 10, 4),
			exp(18, 50, [8, 8, 8], 8, 0),
		);
		expect(repDropoff(allOut, NOW)).toBe(true);
		expect(repDropoff(dropping, NOW)).toBe(true);
	});

	test("one signal alone never recommends a deload", () => {
		expect(missedReps(missing, NOW)).toBe(true);
		const c = deloadCheck({
			now: NOW,
			states: { a: missing, b: missing },
			mainLifts: [],
			readiness: [],
			deloadThisWeek: false,
			weeksSinceDeload: 6,
		});
		expect(c.agreeing).toBe(1);
		expect(c.recommend).toBe(false);
	});

	test("two agreeing signals recommend one", () => {
		const c = deloadCheck({
			now: NOW,
			states: { a: missing, b: missing, c: dropping, d: dropping },
			mainLifts: [],
			readiness: ["low", "low", "normal"],
			deloadThisWeek: false,
			weeksSinceDeload: 6,
		});
		expect(
			c.signals
				.filter((s) => s.hit)
				.map((s) => s.code)
				.sort(),
		).toEqual(["low_readiness", "missed_reps", "rep_dropoff"]);
		expect(c.recommend).toBe(true);
	});

	test("not during a deload or right after one", () => {
		const base = {
			now: NOW,
			states: { a: missing, b: missing },
			mainLifts: [],
			readiness: ["low", "low"] as const,
		};
		expect(
			deloadCheck({ ...base, deloadThisWeek: true, weeksSinceDeload: 0 })
				.blockedBy,
		).toBe("deload_now");
		expect(
			deloadCheck({ ...base, deloadThisWeek: false, weeksSinceDeload: 1 })
				.blockedBy,
		).toBe("recent_deload");
		expect(
			deloadCheck({
				...base,
				deloadThisWeek: false,
				rampIn: true,
				weeksSinceDeload: null,
			}).blockedBy,
		).toBe("ramp_in");
	});
});

describe("volume", () => {
	const muscles = (id: string) =>
		({
			bench: { primary: ["chest"], secondary: ["triceps", "shoulders"] },
			curl: { primary: ["biceps"], secondary: [] },
		})[id];

	test("hard sets: direct 1, synergist ½, warm-ups and easy sets excluded", () => {
		const out = hardSetsByGroup(
			[
				{ exerciseId: "bench", setType: "normal", rir: 2 },
				{ exerciseId: "bench", setType: "normal", rir: null },
				{ exerciseId: "bench", setType: "warmup", rir: 6 },
				{ exerciseId: "curl", setType: "normal", rir: 5 },
			],
			muscles,
		);
		expect(out).toEqual({ chest: 2, triceps: 1, shoulders: 1 });
	});

	test("±2 per mesocycle inside 8–20", () => {
		const none = {
			soreness: 1,
			pump: 2,
			plateaued: 0,
			regressed: 0,
			missedReps: 0,
		};
		expect(adjustTarget("chest", 12, { ...none, plateaued: 1 }).to).toBe(14);
		expect(adjustTarget("chest", 20, { ...none, plateaued: 1 }).to).toBe(20);
		expect(
			adjustTarget("chest", 12, { ...none, soreness: 3, regressed: 1 }).to,
		).toBe(10);
		expect(
			adjustTarget("chest", 8, { ...none, soreness: 3, missedReps: 1 }).to,
		).toBe(8);
		expect(adjustTarget("chest", 12, none).to).toBe(12);
	});

	test("heat levels", () => {
		expect(heatLevel(0, 10)).toBe("none");
		expect(heatLevel(4, 10)).toBe("low");
		expect(heatLevel(7, 10)).toBe("building");
		expect(heatLevel(10, 10)).toBe("target");
		expect(heatLevel(21, 18)).toBe("high");
	});
});

describe("next block", () => {
	test("4–6 weeks ending in a deload, first half 2 under target", () => {
		const targets = comebackEndTargets();
		const specs = blockSpecs({ firstWeek: 9, mesocycle: 3, weeks: 5, targets });
		expect(specs.map((s) => s.phase)).toEqual([
			"build",
			"build",
			"build",
			"build",
			"deload",
		]);
		expect(specs.map((s) => s.week)).toEqual([9, 10, 11, 12, 13]);
		expect(specs.map((s) => s.targets.chest)).toEqual([10, 10, 12, 12, 6]);
		expect(specs[0].rirCompound).toBe(3);
		expect(specs.at(-1)?.loadMultiplier).toBe(0.95);
		expect(
			blockSpecs({ firstWeek: 1, mesocycle: 0, weeks: 9, targets }),
		).toHaveLength(6);
		expect(
			blockSpecs({ firstWeek: 1, mesocycle: 0, weeks: 2, targets }),
		).toHaveLength(4);
	});

	test("targets move by the group's signals", () => {
		const { targets } = nextTargets(comebackEndTargets(), {
			chest: {
				soreness: 1,
				pump: 2,
				plateaued: 1,
				regressed: 0,
				missedReps: 0,
			},
		});
		expect(targets.chest).toBe(14);
		expect(targets.back).toBe(12);
	});
});

describe("plateau fixes", () => {
	const item = {
		exerciseId: "Barbell_Squat",
		sets: 3,
		repMin: 3,
		repMax: 5,
		targetRir: 2,
		targetLoadKg: null,
	};
	test("deload first, then rep range, variation and volume", () => {
		const fixes = plateauFixes({
			exerciseId: "Barbell_Squat",
			item,
			isolation: false,
			group: "quads",
			groupSets: 12,
			weeksSinceDeload: 6,
			available: () => true,
		});
		expect(fixes.map((f) => f.code)).toEqual([
			"deload_first",
			"rep_range",
			"variation",
			"volume",
		]);
		expect(fixes[2]).toMatchObject({ to: "Front_Squat_Clean_Grip" });
	});
	test("rep ranges move away from the current one", () => {
		expect(nextRepRange([3, 5], false)).toEqual([6, 10]);
		expect(nextRepRange([8, 12], false)).toEqual([4, 6]);
		expect(nextRepRange([10, 15], true)).toEqual([12, 15]);
		expect(nextRepRange([12, 15], true)).toEqual([8, 12]);
	});
});

describe("weekly review facts", () => {
	const input = (
		painFlags: Parameters<typeof reviewFacts>[0]["painFlags"] = [],
	): Parameters<typeof reviewFacts>[0] => ({
		weekStart: "2026-11-23",
		sessionsDone: 3,
		sessionsPlanned: 4,
		setsDone: 50,
		setsPlanned: 60,
		volume: [{ group: "chest", done: 5, target: 12 }],
		lifts: [
			{
				exerciseId: "a",
				name: "Bench",
				current: 101,
				weekChange: 1.5,
				slopePctWk: 1,
				plateau: false,
			},
			{
				exerciseId: "b",
				name: "Squat",
				current: 140,
				weekChange: 0,
				slopePctWk: 0,
				plateau: true,
			},
		],
		prs: [],
		deload: null,
		nextWeek: { week: 6, phase: "build" },
		readinessAvg: 4,
		painFlags,
	});
	test("lines come from engine numbers", () => {
		const r = reviewFacts(input());
		expect(r.improved[0]).toBe("Bench: e1RM up 1.5 kg to 101 kg.");
		expect(r.stalled).toContain("Squat: e1RM flat around 140 kg for 4+ weeks.");
		expect(r.stalled).toContain("3 of 4 planned sessions done.");
		expect(r.focus.some((f) => f.includes("Squat"))).toBe(true);
		expect(r.focus.some((f) => f.includes("Bring chest"))).toBe(true);
	});
	test("pain flags lead the focus and drop added work for the flagged area", () => {
		// Knee flag: the squat (b) is covered, bench (a) is not; chest volume is not a knee group.
		const knee = reviewFacts(
			input([{ region: "knee", level: "amber" }]),
			(id) => id === "b",
		);
		expect(knee.focus[0]).toContain("Pain flag on your knee");
		expect(knee.focus.some((f) => f.includes("Try a fix"))).toBe(false);
		expect(knee.focus.some((f) => f.includes("Bring chest"))).toBe(true);
		// Shoulder flag: chest volume is held back, the squat fix stays.
		const shoulder = reviewFacts(
			input([{ region: "shoulder", level: "red" }]),
			() => false,
		);
		expect(shoulder.focus[0]).toContain("physiotherapist");
		expect(shoulder.focus.some((f) => f.includes("Bring chest"))).toBe(false);
		expect(shoulder.focus.some((f) => f.includes("Squat"))).toBe(true);
	});
	test("running: week summary, missed runs, gate states", () => {
		const running = {
			level: "walk-run step 3 of 9",
			runsDone: 2,
			runsPlanned: 3,
			minutes: 56,
			km: 6.2,
			gates: { green: 2, amber: 0, red: 0, unchecked: 0 },
			gate: "green" as const,
			restUntil: null,
			physio: false,
		};
		const green = reviewFacts({ ...input(), running });
		expect(green.improved).toContain(
			"Running: 2 runs, 56 min, 6.2 km, every pain check green.",
		);
		expect(green.stalled.some((l) => l.startsWith("2 of 3 planned runs"))).toBe(
			true,
		);
		expect(green.focus).toContain(
			"Running: walk-run step 3 of 9; two green checks move you on.",
		);
		const red = reviewFacts({
			...input(),
			running: {
				...running,
				gates: { green: 1, amber: 0, red: 1, unchecked: 0 },
				gate: "red",
				restUntil: "2026-12-02",
				physio: true,
			},
		});
		expect(red.stalled).toContain("Pain checks after runs: 0 amber, 1 red.");
		expect(red.focus.some((f) => f.includes("paused until 2026-12-02"))).toBe(
			true,
		);
		expect(red.focus.some((f) => f.includes("physiotherapist"))).toBe(true);
		expect(red.focus.some((f) => f.includes("two green checks"))).toBe(false);
	});
});
