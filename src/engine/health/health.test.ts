import { describe, expect, test } from "bun:test";
import {
	adjustToday,
	type DailyCheckin,
	energyPattern,
	wellness,
} from "./checkin.ts";
import { type HealthCtx, validateHealthDraft } from "./drafts.ts";
import { filterOf, ladderFor } from "./ladders.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
	healthMode,
	homeLevel,
	levelForDay,
	modeNotes,
	packScreen,
	runPathAllowed,
} from "./profile.ts";
import {
	type Bump,
	type Exposure,
	type LoadKind,
	type ProgressCtx,
	replay,
	startRank,
} from "./progression.ts";
import { mobilitySession, strengthSession } from "./session.ts";
import {
	movementMinutes,
	nextUp,
	type PlanInput,
	planWeek,
	refitWalks,
	reshuffle,
} from "./week.ts";

const NOW = Date.parse("2026-12-02T08:00:00Z");
const DAY = 86_400_000;

/** The second user: gym and home, dumbbells, bands and a mat. */
function secondUser(): HealthProfile {
	const p = defaultHealthProfile(NOW);
	return {
		...p,
		equipment: {
			items: ["bands", "dumbbells", "mat"],
			bands: ["light", "medium", "heavy"],
			dumbbellsKg: [4, 6, 8],
			kettlebellsKg: [],
			gym: "occasionally",
		},
		days: [0, 2, 4, 5],
		gymDays: [4],
		minutes: 45,
		activity: { days: 2, minutes: 40, strengthDays: 1, walk30: "yes" },
	};
}

const pregnant = (p: HealthProfile): HealthProfile => ({
	...p,
	pregnancy: { status: "pregnant", since: null, due: null },
});

describe("profile", () => {
	test("screen: chest pain blocks until assessed; another yes is light until cleared", () => {
		const p = defaultHealthProfile(NOW);
		const answers = {
			heart: false,
			chest_pain: true,
			dizziness: false,
			chronic: false,
			medication: false,
			joint: false,
			supervised: false,
		};
		expect(healthMode({ ...p, screen: { ...p.screen, answers } }, NOW)).toBe(
			"blocked",
		);
		expect(
			healthMode(
				{ ...p, screen: { ...p.screen, answers, assessed: true } },
				NOW,
			),
		).toBe("light");
		const joint = { ...answers, chest_pain: false, joint: true };
		expect(
			healthMode({ ...p, screen: { ...p.screen, answers: joint } }, NOW),
		).toBe("light");
		expect(
			healthMode(
				{ ...p, screen: { ...p.screen, answers: joint, cleared: "yes" } },
				NOW,
			),
		).toBe("normal");
	});

	test("screen: a partly answered screen keeps its yes, its follow-ups and the regions", () => {
		const p = defaultHealthProfile(NOW);
		const follow = {
			cleared: "yes" as const,
			assessed: false,
			regions: ["knee" as const],
		};
		// Chest pain yes with the last question left blank: still blocked.
		const urgent = packScreen({ chest_pain: true, heart: false }, follow);
		expect(urgent.answers?.chest_pain).toBe(true);
		expect(urgent.answers?.supervised).toBeNull();
		expect(healthMode({ ...p, screen: { ...p.screen, ...urgent } }, NOW)).toBe(
			"blocked",
		);
		const joint = packScreen({ joint: true }, { ...follow, cleared: "no" });
		expect(joint.regions).toEqual(["knee"]);
		expect(healthMode({ ...p, screen: { ...p.screen, ...joint } }, NOW)).toBe(
			"light",
		);
		// Nothing answered is a skipped screen; a no to the joint question drops the regions.
		expect(packScreen({}, follow).answers).toBeNull();
		expect(packScreen({}, follow).regions).toEqual(["knee"]);
		expect(packScreen({ joint: false }, follow).regions).toEqual([]);
	});

	test("pregnancy keeps its protections and its note under light mode", () => {
		const p = pregnant(secondUser());
		const light: HealthProfile = {
			...p,
			prefs: { ...p.prefs, jumpOk: true },
			screen: {
				...p.screen,
				...packScreen(
					{ joint: true },
					{ cleared: "unsure", assessed: false, regions: [] },
				),
			},
		};
		expect(healthMode(light, NOW)).toBe("light");
		expect(modeNotes(light, NOW)).toEqual(["light", "pregnancy"]);
		const f = filterOf(light);
		expect(f.noSupine).toBe(true);
		expect(f.jumpOk).toBe(false);
		expect(modeNotes(secondUser(), NOW)).toEqual([]);
	});

	test("pregnancy and early postpartum are their own modes", () => {
		const p = defaultHealthProfile(NOW);
		const preg = {
			...p,
			pregnancy: { status: "pregnant" as const, since: null, due: null },
		};
		expect(healthMode(preg, NOW)).toBe("pregnancy");
		const pp = (since: string) => ({
			...p,
			pregnancy: { status: "postpartum" as const, since, due: null },
		});
		expect(healthMode(pp("2026-11-01"), NOW)).toBe("postpartum");
		expect(healthMode(pp("2026-06-01"), NOW)).toBe("normal");
		expect(runPathAllowed(preg, NOW)).toBe(false);
		expect(
			runPathAllowed(
				{ ...p, prefs: { ...p.prefs, dislikes: ["running"] } },
				NOW,
			),
		).toBe(false);
		expect(runPathAllowed(p, NOW)).toBe(true);
	});

	test("equipment level per day: gym days use the gym, home days her kit", () => {
		const p = secondUser();
		expect(homeLevel(p)).toBe("db");
		expect(levelForDay(p, 4)).toBe("gym");
		expect(levelForDay(p, 0)).toBe("db");
	});
});

describe("ladders", () => {
	const f = filterOf(secondUser());
	test("home levels are cumulative; advanced bodyweight rungs give way", () => {
		const squat = ladderFor("squat", "db", f).map((r) => r.ex);
		expect(squat[0]).toBe("stal-sit-to-stand");
		expect(squat).toContain("Squats_-_With_Bands");
		expect(squat).toContain("Goblet_Squat");
		expect(squat).not.toContain("stal-pistol-to-box");
		expect(squat).not.toContain("Front_Squats_With_Two_Kettlebells");
		expect(
			ladderFor("squat", "none", filterOf(defaultHealthProfile(NOW))).map(
				(r) => r.ex,
			),
		).toContain("stal-pistol-to-box");
	});
	test("floor and pregnancy filters; pull without kit falls back safely", () => {
		const noFloor = { ...f, floorOk: false };
		expect(ladderFor("core", "none", noFloor).map((r) => r.ex)).toEqual([
			"stal-single-leg-stand",
		]);
		const preg = filterOf(pregnant(secondUser()));
		expect(ladderFor("hinge", "db", preg).some((r) => r.supine)).toBe(false);
		const bare = filterOf(defaultHealthProfile(NOW));
		expect(ladderFor("pull", "none", bare).map((r) => r.ex)).toEqual([
			"stal-prone-ytw",
		]);
	});
	test("no bands, no band rungs, even at the dumbbell level", () => {
		const p = secondUser();
		const noBands = filterOf({
			...p,
			equipment: { ...p.equipment, items: ["dumbbells", "mat"], bands: [] },
		});
		expect(ladderFor("pull", "db", noBands).map((r) => r.ex)).toEqual([
			"stal-prone-ytw",
			"One-Arm_Dumbbell_Row",
			"Bent_Over_Two-Dumbbell_Row",
		]);
		expect(
			ladderFor("pull", "db", f).some((r) => r.ex === "stal-seated-band-row"),
		).toBe(true);
	});
	test("gym days have their own column", () => {
		expect(ladderFor("pull", "gym", f).find((r) => r.main)?.ex).toBe(
			"Seated_Cable_Rows",
		);
		expect(ladderFor("core", "gym", f)[0]?.ex).toBe("Dead_Bug");
	});
});

describe("progression", () => {
	const f = filterOf(secondUser());
	const load = (id: string): LoadKind =>
		id.includes("band") || id.includes("Band")
			? { kind: "band" }
			: id.includes("Dumbbell") || id === "Goblet_Squat"
				? { kind: "kg", step: 2 }
				: { kind: "bw" };
	const ctx = (over: Partial<ProgressCtx> = {}): ProgressCtx => ({
		pattern: "push",
		level: "none",
		ladder: ladderFor("push", "none", f),
		startRank: 1,
		startSets: 2,
		conservative: false,
		hold: false,
		bands: ["light", "medium", "heavy"],
		dumbbellsKg: [4, 6, 8],
		loadOf: load,
		now: NOW,
		...over,
	});
	const ex = (
		d: number,
		exerciseId: string,
		reps: number[],
		effort: Exposure["effort"] = "good",
		extra: Partial<Exposure> = {},
	): Exposure => ({
		at: NOW - (8 - d) * DAY,
		exerciseId,
		reps,
		seconds: [],
		kg: null,
		band: null,
		effort,
		...extra,
	});

	test("calibration starts at the tier's rung and adjusts once", () => {
		expect(startRank("inactive", "push", false)).toBe(0);
		expect(startRank("some", "squat", true)).toBe(0);
		const s0 = replay(ctx(), []);
		expect(s0.rung.ex).toBe("Incline_Push-Up");
		expect(s0.reason).toBe("CALIBRATE");
		const down = replay(ctx(), [ex(1, "Incline_Push-Up", [3, 3])]);
		expect(down.rung.ex).toBe("stal-wall-push-up");
		expect(down.reason).toBe("CALIBRATE_DOWN");
		const up = replay(ctx(), [ex(1, "Incline_Push-Up", [15, 15], "easy")]);
		expect(up.rung.ex).toBe("stal-knee-push-up");
		expect(up.reason).toBe("CALIBRATE_UP");
	});

	test("reps first, then the next rung after two exposures at the top", () => {
		const c = ctx();
		const a = replay(c, [ex(1, "Incline_Push-Up", [10, 9])]);
		expect(a.reason).toBe("ADD_REP");
		expect(a.target).toBe(10);
		const b = replay(c, [
			ex(1, "Incline_Push-Up", [10, 9]),
			ex(3, "Incline_Push-Up", [15, 15]),
		]);
		expect(b.reason).toBe("ADD_REP");
		const top = replay(c, [
			ex(1, "Incline_Push-Up", [10, 9]),
			ex(3, "Incline_Push-Up", [15, 15]),
			ex(5, "Incline_Push-Up", [15, 15]),
		]);
		expect(top.reason).toBe("NEXT_VARIATION");
		expect(top.rung.ex).toBe("stal-knee-push-up");
		expect(top.target).toBe(8);
	});

	test("two misses right after advancing step back with slow lowering", () => {
		const c = ctx();
		const s = replay(c, [
			ex(1, "Incline_Push-Up", [12, 12]),
			ex(3, "Incline_Push-Up", [15, 15], "easy"),
			ex(5, "stal-knee-push-up", [5, 4], "hard"),
			ex(7, "stal-knee-push-up", [5, 4], "couldnt_finish"),
		]);
		expect(s.reason).toBe("RUNG_TOO_HARD");
		expect(s.rung.ex).toBe("Incline_Push-Up");
		expect(s.tempo).toBe("3-1-1");
	});

	test("bands step up before the rung changes", () => {
		const c = ctx({
			pattern: "pull",
			level: "bands",
			ladder: ladderFor("pull", "bands", f),
			startRank: 2,
		});
		expect(c.ladder[2]?.ex).toBe("Band_Pull_Apart");
		const s = replay(c, [
			ex(1, "Band_Pull_Apart", [12, 12], "good", { band: "light" }),
			ex(3, "Band_Pull_Apart", [15, 15], "easy", { band: "light" }),
		]);
		expect(s.reason).toBe("NEXT_BAND");
		expect(s.band).toBe("medium");
		expect(s.rung.ex).toBe("Band_Pull_Apart");
	});

	test("dumbbells move to the next weight she owns; a big jump on the legs is over 5 kg", () => {
		const c = ctx({
			pattern: "squat",
			level: "db",
			ladder: ladderFor("squat", "db", f),
			startRank: 5,
		});
		expect(c.ladder[5]?.ex).toBe("Goblet_Squat");
		const ok = replay(c, [
			ex(1, "Goblet_Squat", [12, 12], "good", { kg: 6 }),
			ex(3, "Goblet_Squat", [15, 15], "easy", { kg: 6 }),
		]);
		// 6 → 8 kg is +33 %, but only 2 kg more on legs that already lift most of her body.
		expect(ok.reason).toBe("ADD_LOAD");
		expect(ok.loadKg).toBe(8);
		const far = replay(ctx({ ...c, dumbbellsKg: [6, 12] }), [
			ex(1, "Goblet_Squat", [12, 12], "good", { kg: 6 }),
			ex(3, "Goblet_Squat", [15, 15], "easy", { kg: 6 }),
		]);
		expect(far.reason).toBe("NEXT_VARIATION");
		const c2 = ctx({ ...c, dumbbellsKg: [10, 12] });
		const s2 = replay(c2, [
			ex(1, "Goblet_Squat", [12, 12], "good", { kg: 10 }),
			ex(3, "Goblet_Squat", [15, 15], "easy", { kg: 10 }),
		]);
		expect(s2.reason).toBe("ADD_LOAD");
		expect(s2.loadKg).toBe(12);
	});

	test("conservative: reps only, no new rung", () => {
		const s = replay(ctx({ conservative: true }), [
			ex(1, "Incline_Push-Up", [12, 12]),
			ex(3, "Incline_Push-Up", [15, 15], "easy"),
			ex(5, "Incline_Push-Up", [15, 15], "easy"),
		]);
		expect(s.rung.ex).toBe("Incline_Push-Up");
		expect(s.target).toBe(16);
		expect(s.repMax).toBe(20);
	});

	test("holds progress by 5 s up to 45 s", () => {
		const c = ctx({
			pattern: "core",
			ladder: ladderFor("core", "none", f),
			startRank: 3,
		});
		expect(c.ladder[3]?.ex).toBe("Plank");
		const s = replay(c, [
			{ ...ex(1, "Plank", []), seconds: [20, 20] },
			{ ...ex(3, "Plank", []), seconds: [25, 25] },
		]);
		expect(s.reason).toBe("ADD_TIME");
		expect(s.target).toBe(30);
	});

	test("re-entry after two weeks off: one rung down, starting sets", () => {
		const c = ctx({ startSets: 1 });
		const s = replay({ ...c, now: NOW + 20 * DAY }, [
			ex(1, "Incline_Push-Up", [12, 12]),
			ex(3, "Incline_Push-Up", [15, 15], "easy"),
		]);
		expect(s.reason).toBe("REENTRY");
		expect(s.rung.ex).toBe("Incline_Push-Up");
		expect(s.sets).toBe(1);
	});

	test("harder version on request: one rung up, calibrating there, kept by later logs", () => {
		const c = ctx();
		const asked: Bump = { at: NOW - 6 * DAY, exerciseId: "stal-knee-push-up" };
		const s = replay(c, [], [asked]);
		expect(s.rung.ex).toBe("stal-knee-push-up");
		expect(s.reason).toBe("HARDER");
		expect(s.calibrating).toBe(true);
		expect(s.target).toBe(15);
		// What she logs afterwards progresses from the new rung.
		const later = replay(c, [ex(4, "stal-knee-push-up", [10, 9])], [asked]);
		expect(later.rung.ex).toBe("stal-knee-push-up");
		expect(later.reason).toBe("ADD_REP");
		// Logged before the request: it counts on the old rung, then the request moves up.
		const before = replay(c, [ex(1, "Incline_Push-Up", [12, 12])], [asked]);
		expect(before.rung.ex).toBe("stal-knee-push-up");
		expect(before.reason).toBe("HARDER");
		// Asked during a workout (the session's start): that workout is the new rung's first.
		const during = ex(3, "stal-knee-push-up", [15, 15], "easy");
		const s3 = replay(
			c,
			[during],
			[{ at: during.at, exerciseId: "stal-knee-push-up" }],
		);
		expect(s3.reason).toBe("CALIBRATE_UP");
		expect(s3.rung.ex).toBe("Pushups");
	});

	test("harder version: never two rungs at once, never while kept conservative", () => {
		const twoUp: Bump = { at: NOW - 6 * DAY, exerciseId: "Pushups" };
		expect(replay(ctx(), [], [twoUp]).rung.ex).toBe("Incline_Push-Up");
		const kept = replay(
			ctx({ conservative: true }),
			[],
			[{ at: NOW - 6 * DAY, exerciseId: "stal-knee-push-up" }],
		);
		expect(kept.rung.ex).toBe("Incline_Push-Up");
		expect(kept.reason).toBe("CALIBRATE");
		// A request the ladder no longer has (equipment changed) is ignored.
		expect(
			replay(ctx(), [], [{ at: NOW - DAY, exerciseId: "Goblet_Squat" }]).rung
				.ex,
		).toBe("Incline_Push-Up");
	});

	test("harder version on a tempo rung: the next rung by position", () => {
		const c = ctx({
			pattern: "squat",
			ladder: ladderFor("squat", "none", f),
			startRank: 1,
		});
		expect(c.ladder[1]?.ex).toBe("Bodyweight_Squat");
		const s = replay(
			c,
			[],
			[{ at: NOW - 6 * DAY, exerciseId: "Bodyweight_Squat" }],
		);
		expect(s.rank).toBe(2);
		expect(s.tempo).toBe("3-1-1");
		expect(s.reason).toBe("HARDER");
	});

	test("fast start: placed at the bottom, an easy first time moves two rungs", () => {
		const easyFirst = [ex(1, "stal-wall-push-up", [15, 15], "easy")];
		const fast = replay(ctx({ startRank: 0, fastStart: true }), easyFirst);
		expect(fast.reason).toBe("CALIBRATE_UP");
		expect(fast.rung.ex).toBe("stal-knee-push-up");
		// Without it (not inactive, or 65+ on the legs): one rung.
		expect(replay(ctx({ startRank: 0 }), easyFirst).rung.ex).toBe(
			"Incline_Push-Up",
		);
		// Kept conservative: no move at all.
		expect(
			replay(
				ctx({ startRank: 0, fastStart: true, conservative: true }),
				easyFirst,
			).rung.ex,
		).toBe("stal-wall-push-up");
		// Not easy, or not at the top: the normal first-time rules.
		expect(
			replay(ctx({ startRank: 0, fastStart: true }), [
				ex(1, "stal-wall-push-up", [15, 15], "good"),
			]).rung.ex,
		).toBe("stal-wall-push-up");
		// Only her first calibration: after a harder version she asked for, one rung.
		const asked: Bump = { at: NOW - 8 * DAY, exerciseId: "Incline_Push-Up" };
		const after = replay(
			ctx({ startRank: 0, fastStart: true }),
			[ex(1, "Incline_Push-Up", [15, 15], "easy")],
			[asked],
		);
		expect(after.rung.ex).toBe("stal-knee-push-up");
	});

	test("the weekly gate holds the latest advance", () => {
		const s = replay(ctx({ hold: true }), [
			ex(1, "Incline_Push-Up", [12, 12]),
			ex(3, "Incline_Push-Up", [15, 15], "easy"),
		]);
		expect(s.reason).toBe("HOLD");
		expect(s.rung.ex).toBe("Incline_Push-Up");
	});
});

describe("week", () => {
	const input = (over: Partial<PlanInput> = {}): PlanInput => ({
		profile: secondUser(),
		mode: "normal",
		weekStart: "2026-11-30",
		last: null,
		before: null,
		energyLow: false,
		maintenance: false,
		daysOff: null,
		...over,
	});

	test("four days × 45 min: two strength sessions apart, walks and mobility", () => {
		const w = planWeek(input());
		expect(w.targets).toEqual({
			aerobicMin: 90,
			strengthN: 2,
			mobilityN: 2,
			balanceN: 0,
		});
		const s = w.queue.filter((q) => q.kind === "strength");
		expect(s.map((q) => q.day)).toEqual([0, 4]);
		expect(w.queue.filter((q) => q.kind === "aerobic").length).toBeGreaterThan(
			0,
		);
		expect(w.queue.filter((q) => q.kind === "mobility").length).toBe(2);
		expect(
			w.queue
				.filter((q) => q.kind === "aerobic")
				.reduce((n, q) => n + q.minutes, 0),
		).toBeGreaterThanOrEqual(85);
	});

	test("two days × 20 min: strength first, walking covers the rest", () => {
		const p = { ...secondUser(), days: [1, 4] as const, minutes: 20 as const };
		const w = planWeek(input({ profile: { ...p, days: [...p.days] } }));
		expect(w.queue.filter((q) => q.kind === "strength").length).toBe(2);
		expect(w.reasons).toContain("AEROBIC_VIA_EVERYDAY");
	});

	test("ramp from what she did, right-size after two thin weeks", () => {
		const targets = { aerobicMin: 90, strengthN: 2, mobilityN: 2, balanceN: 0 };
		const up = planWeek(
			input({ last: { targets, movementMin: 100, completion: 0.95 } }),
		);
		expect(up.targets.aerobicMin).toBe(115);
		const small = planWeek(
			input({
				last: { targets, movementMin: 30, completion: 0.3 },
				before: { targets, movementMin: 20, completion: 0.4 },
			}),
		);
		expect(small.targets.aerobicMin).toBe(35);
		expect(small.reasons).toContain("RIGHT_SIZE");
		// Thin on the plan but lots of other movement: right-sizing never raises the target.
		const busy = planWeek(
			input({
				last: { targets, movementMin: 400, completion: 0.3 },
				before: { targets, movementMin: 300, completion: 0.4 },
			}),
		);
		expect(busy.reasons).toContain("RIGHT_SIZE");
		expect(busy.targets.aerobicMin).toBe(90);
		const capped = planWeek(
			input({
				last: {
					targets: { ...targets, aerobicMin: 150 },
					movementMin: 200,
					completion: 1,
				},
			}),
		);
		expect(capped.targets.aerobicMin).toBe(150);
	});

	test("blocked screen: no plan", () => {
		const w = planWeek(input({ mode: "blocked" }));
		expect(w.queue).toEqual([]);
		expect(w.reasons).toEqual(["SCREEN_BLOCKED"]);
	});

	test("after a week off strength at home starts short, after two also the gym", () => {
		const targets = { aerobicMin: 90, strengthN: 2, mobilityN: 2, balanceN: 0 };
		const versions = (daysOff: number) =>
			planWeek(
				input({ last: { targets, movementMin: 0, completion: 0 }, daysOff }),
			)
				.queue.filter((q) => q.kind === "strength")
				.map((q) => [q.day === 4 ? "gym" : "home", q.version]);
		expect(versions(9)).toEqual([
			["home", "short"],
			["gym", "full"],
		]);
		expect(versions(14)).toEqual([
			["home", "short"],
			["gym", "short"],
		]);
	});

	test("missed sessions reshuffle into the days left; nothing doubles up", () => {
		const w = planWeek(input());
		// Thursday, nothing done yet: Mon, Wed sessions were missed.
		const r = reshuffle(w.queue, new Set(), 3, secondUser(), false);
		const live = r.queue.filter((q) => !q.dropped);
		const strength = live.filter((q) => q.kind === "strength");
		expect(strength.length).toBeGreaterThanOrEqual(1);
		expect(new Set(strength.map((q) => q.day)).size).toBe(strength.length);
		expect(live.every((q) => q.day >= 3)).toBe(true);
		for (const d of [3, 4, 5]) {
			const m = live
				.filter((q) => q.day === d)
				.reduce((n, q) => n + q.minutes, 0);
			expect(m).toBeLessThanOrEqual(45);
		}
		expect(r.reasons[0]).toBe("DROP_MOBILITY");
	});

	test("Sunday with everything left keeps one strength session", () => {
		const w = planWeek(input());
		const r = reshuffle(w.queue, new Set(), 6, secondUser(), false);
		const live = r.queue.filter((q) => !q.dropped);
		expect(live.filter((q) => q.kind === "strength").length).toBe(1);
		expect(live.every((q) => q.day === 6)).toBe(true);
	});

	test("next up skips strength once strength is done today", () => {
		const w = planWeek(input());
		const first = nextUp(w.queue, new Set(), false);
		expect(first?.id).toBe("S-A");
		const after = nextUp(w.queue, new Set(["S-A"]), true);
		expect(after?.kind).not.toBe("strength");
	});

	test("a session she added keeps its day: no reshuffle moves it or puts strength there", () => {
		const w = planWeek(input());
		const free = ([3, 4, 5, 6] as const).find(
			(d) => !w.queue.some((q) => q.kind === "strength" && q.day === d),
		);
		if (free == null) throw new Error("no free day");
		const extra = {
			id: "S-X1",
			kind: "strength" as const,
			label: "A" as const,
			minutes: 20,
			modality: null,
			day: free,
			version: "full" as const,
			status: "planned" as const,
			extra: true,
		};
		const r = reshuffle([...w.queue, extra], new Set(), 3, secondUser(), false);
		expect(r.queue.find((q) => q.id === "S-X1")).toEqual(extra);
		const strength = r.queue.filter(
			(q) => q.kind === "strength" && !q.dropped && q.day === free,
		);
		expect(strength.map((q) => q.id)).toEqual(["S-X1"]);
		// Next up only on its day; her planned sessions come first.
		expect(nextUp([extra], new Set(), false, 2)).toBeNull();
		expect(nextUp([extra], new Set(), false, free)?.id).toBe("S-X1");
	});

	test("a walk she added stays when runs refit her walks, on top of her minutes", () => {
		const w = planWeek(input());
		const extra = {
			id: "WX1",
			kind: "aerobic" as const,
			label: null,
			minutes: 30,
			modality: "brisk_walk" as const,
			day: 6 as const,
			version: "full" as const,
			status: "planned" as const,
			extra: true,
		};
		const walks = (q: typeof w.queue) =>
			q
				.filter((x) => x.kind === "aerobic" && !x.extra)
				.reduce((n, x) => n + x.minutes, 0);
		const out = refitWalks([...w.queue, extra], w.queue, new Set());
		expect(out).toContainEqual(extra);
		expect(walks(out)).toBe(walks(w.queue));
	});

	test("movement minutes: vigorous counts double, easy not at all", () => {
		expect(movementMinutes(20, "vigorous")).toBe(40);
		expect(movementMinutes(30, "moderate")).toBe(30);
		expect(movementMinutes(30, "easy")).toBe(0);
	});
});

describe("sessions", () => {
	const f = filterOf(secondUser());
	const states = new Map(
		(["squat", "push", "hinge", "pull", "core", "carry"] as const).map((p) => [
			p,
			replay(
				{
					pattern: p,
					level: "db",
					ladder: ladderFor(p, "db", f),
					startRank: 1,
					startSets: 2,
					conservative: false,
					hold: false,
					bands: [],
					dumbbellsKg: [],
					loadOf: () => ({ kind: "bw" }),
					now: NOW,
				},
				[],
			),
		]),
	);

	test("the 10-minute version: 4 patterns × 2 rounds", () => {
		const s = strengthSession({
			label: "A",
			minutes: 45,
			version: "short",
			states,
			easy: false,
		});
		expect(s.format).toBe("circuit");
		expect(s.rounds).toBe(2);
		expect(s.exercises.map((e) => e.slot)).toEqual([
			"squat@db",
			"push@db",
			"hinge@db",
			"pull@db",
		]);
	});

	test("format follows the minutes; an easy day takes a set off, never adds", () => {
		expect(
			strengthSession({
				label: "A",
				minutes: 20,
				version: "full",
				states,
				easy: false,
			}).format,
		).toBe("circuit");
		expect(
			strengthSession({
				label: "A",
				minutes: 30,
				version: "full",
				states,
				easy: false,
			}).format,
		).toBe("pairs");
		const full = strengthSession({
			label: "A",
			minutes: 45,
			version: "full",
			states,
			easy: false,
		});
		const easy = strengthSession({
			label: "A",
			minutes: 45,
			version: "full",
			states,
			easy: true,
		});
		expect(full.format).toBe("full");
		for (const [i, e] of easy.exercises.entries()) {
			expect(e.sets).toBeLessThanOrEqual(full.exercises[i]?.sets ?? 0);
			expect(e.targetRir).toBe(4);
		}
	});

	test("mobility: floor moves filtered, balance at 65+", () => {
		const m = mobilitySession({
			n: 1,
			filter: { ...f, floorOk: false },
			balance: true,
		});
		expect(m.exercises.map((e) => e.exerciseId)).not.toContain("Cat_Stretch");
		expect(m.exercises.some((e) => e.slot === "balance")).toBe(true);
	});
});

describe("check-ins", () => {
	const c = (
		date: string,
		energy: number,
		mood = 3,
		sleep = 3,
	): DailyCheckin => ({
		date,
		energy,
		mood,
		sleep,
		ill: "none",
	});
	const days = (n: number, f: (i: number) => DailyCheckin) =>
		Array.from({ length: n }, (_, i) => f(i));
	const date = (i: number) =>
		new Date(Date.parse("2026-12-01T00:00:00Z") - i * DAY)
			.toISOString()
			.slice(0, 10);

	test("ill below the neck means rest; a low day offers gentler options", () => {
		expect(
			adjustToday(
				"strength",
				{ ...c("2026-12-01", 4), ill: "below_neck_or_fever" },
				[],
			).options,
		).toEqual(["rest"]);
		const low = adjustToday("strength", c("2026-12-01", 1, 2, 2), []);
		expect(low.level).toBe("low");
		expect(low.options[0]).toBe("short_easy");
		expect(
			adjustToday("strength", c("2026-12-01", 4, 4, 4), []).options,
		).toEqual(["as_planned"]);
	});

	test("ten low days in fourteen: referral flags", () => {
		const list = days(14, (i) => c(date(i), i < 11 ? 2 : 4, i < 10 ? 1 : 4));
		const w = wellness(list, "2026-12-01");
		expect(w.flags).toContain("PERSISTENT_LOW_ENERGY");
		expect(w.flags).toContain("PERSISTENT_LOW_MOOD");
		expect(
			wellness(
				days(14, (i) => c(date(i), 3)),
				"2026-12-01",
			).flags,
		).toEqual([]);
	});

	test("energy patterns only after four weeks and 20 check-ins", () => {
		const list = days(28, (i) => c(date(i), i % 2 === 0 ? 4 : 3));
		const active = new Set(
			list.filter((_, i) => i % 2 === 1).map((x) => x.date),
		);
		const p = energyPattern(list, active);
		expect(p?.afterActive).toBe(4);
		expect(p?.other).toBe(3);
		expect(energyPattern(list.slice(0, 19), active)).toBeNull();
	});
});

describe("drafts", () => {
	const ctx = (p: HealthProfile): HealthCtx => ({
		profile: p,
		mode: healthMode(p, NOW),
		weekday: 0,
		queue: [
			{
				id: "W-1",
				kind: "aerobic",
				label: null,
				minutes: 30,
				modality: "brisk_walk",
				day: 2,
				version: "full",
				status: "planned",
				done: false,
			},
		],
		ladder: () => [],
		rank: () => 0,
		current: () => null,
		name: (id) => id,
		runOk: false,
	});
	const harderCtx = (over: Partial<HealthCtx> = {}): HealthCtx => {
		const ladder = ladderFor("push", "none", filterOf(secondUser()));
		return {
			...ctx(secondUser()),
			ladder: () => ladder,
			rank: () => 1,
			current: () => ladder[1]?.ex ?? null,
			...over,
		};
	};
	const swapTo = (ex: string) => ({
		kind: "health_swap" as const,
		slot: "push@none",
		toExerciseId: ex,
	});

	test("harder version: one rung up when she asks and the slot isn't kept easy", () => {
		const yes = { harderOk: true, conservative: () => false };
		expect(
			validateHealthDraft(swapTo("stal-knee-push-up"), harderCtx(yes)).ok,
		).toBe(true);
		// The coach never gets a harder rung.
		const coach = validateHealthDraft(
			swapTo("stal-knee-push-up"),
			harderCtx({ conservative: () => false }),
		);
		expect(coach.violations.map((v) => v.code)).toEqual(["harder_rung"]);
		// Light, pregnancy or postpartum mode, or an amber region: the same-or-easier rule.
		const kept = validateHealthDraft(
			swapTo("stal-knee-push-up"),
			harderCtx({ harderOk: true, conservative: () => true }),
		);
		expect(kept.violations.map((v) => v.code)).toEqual(["harder_rung"]);
		expect(kept.violations[0]?.message).toBe(coach.violations[0]?.message);
		// Unknown counts as kept easy.
		expect(
			validateHealthDraft(
				swapTo("stal-knee-push-up"),
				harderCtx({ harderOk: true }),
			).ok,
		).toBe(false);
		// Two rungs up: one step at a time.
		const two = validateHealthDraft(swapTo("Pushups"), harderCtx(yes));
		expect(two.violations.map((v) => v.code)).toEqual(["harder_rung"]);
		expect(two.violations[0]?.message).toMatch(/one step at a time/);
		// Easier and the same rung stay allowed.
		expect(
			validateHealthDraft(swapTo("stal-wall-push-up"), harderCtx(yes)).ok,
		).toBe(true);
	});

	const stairs = {
		kind: "health_modality" as const,
		itemId: "W-1",
		modality: "stairs" as const,
	};

	test("stairs and other vigorous cardio are blocked in light, pregnancy and postpartum", () => {
		const light: HealthProfile = {
			...secondUser(),
			screen: {
				...secondUser().screen,
				...packScreen(
					{ joint: true },
					{ cleared: "no", assessed: false, regions: [] },
				),
			},
		};
		expect(healthMode(light, NOW)).toBe("light");
		const v = validateHealthDraft(stairs, ctx(light));
		expect(v.ok).toBe(false);
		expect(v.violations[0]?.code).toBe("mode_limit");
		expect(validateHealthDraft(stairs, ctx(pregnant(light))).ok).toBe(false);
		expect(validateHealthDraft(stairs, ctx(pregnant(secondUser()))).ok).toBe(
			false,
		);
		expect(validateHealthDraft(stairs, ctx(secondUser())).ok).toBe(true);
		expect(
			validateHealthDraft({ ...stairs, modality: "cycling" }, ctx(light)).ok,
		).toBe(true);
	});
});
