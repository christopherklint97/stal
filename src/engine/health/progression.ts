// Progression for bodyweight, band and light-load work (research 05 §6.3): reps first, then a
// harder lever (next load, next band, next rung, 20-rep cap, slow lowering, one more set).
// State is not stored: it is replayed from the logged exposures of one pattern slot, so an
// edited or deleted workout simply changes the result.

import { localDay } from "../run/days.ts";
import {
	BAR_KG,
	gymStart,
	isLower,
	nextStep,
	type Pattern,
	prevStep,
	type Rung,
	startKg,
} from "./ladders.ts";
import { type Effort, type EquipLevel, HEALTH } from "./profile.ts";

export type Exposure = {
	at: number;
	exerciseId: string;
	/** Completed working sets: reps (or seconds for holds and carries). */
	reps: number[];
	seconds: number[];
	/** Heaviest load used, for loaded rungs. */
	kg: number | null;
	band: string | null;
	effort: Effort | null;
	/** Reps the hardest rated set had in it: those done and those left. */
	most?: number | null;
	/** Done outside this slot (a saved workout, a home day): it only tells what she lifts. */
	outside?: boolean;
	/** `outside` and too long ago to say what weight to start with. */
	old?: boolean;
	/** What the workout had, when the user put this in instead. */
	replaced?: string | null;
};

export type Reason =
	| "CALIBRATE"
	| "CALIBRATE_DOWN"
	| "CALIBRATE_UP"
	| "ADD_REP"
	| "ADD_TIME"
	| "REPEAT"
	| "ADD_LOAD"
	| "NEXT_BAND"
	| "NEXT_VARIATION"
	| "REP_CAP_20"
	| "SLOW_LOWERING"
	| "ADD_SET"
	| "TOP_OF_LADDER"
	| "RUNG_TOO_HARD"
	| "CONSERVATIVE"
	| "REENTRY"
	| "HOLD"
	| "SWAPPED"
	| "HARDER"
	// At the gym
	| "FIND_WEIGHT"
	| "MORE_REPS"
	| "LESS_LOAD"
	| "EMPTY_BAR"
	| "BAR_TOO_HEAVY"
	// From how the same movement felt in another workout
	| "EASY_ELSEWHERE"
	| "HARD_ELSEWHERE";

/**
 * She asked for the harder version of a slot (one rung up): from `at` the slot is on that rung,
 * calibrating it like a first time. Replayed with the exposures, like everything else.
 */
export type Bump = { at: number; exerciseId: string };

/** How a rung's exercise is loaded: bodyweight, a band, or kg with a step. */
export type LoadKind =
	{ kind: "bw" } | { kind: "band" } | { kind: "kg"; step: number };

export type PatternState = {
	pattern: Pattern;
	level: EquipLevel;
	rank: number;
	rung: Rung;
	sets: number;
	repMin: number;
	repMax: number;
	/** Ghost reps for the next session (or seconds for holds and carries). */
	target: number;
	tempo: "3-1-1" | "pause" | null;
	band: string | null;
	loadKg: number | null;
	reason: Reason;
	calibrating: boolean;
	atTop: number;
	misses: number;
	justAdvanced: boolean;
	lastAt: number | null;
	/** A long break never ends above this: the last rung she did, or passed by on an easy start. */
	backRank: number | null;
	exposures: number;
	/** Gym: a few sessions over two weeks or more, so the first lift can take a third set. */
	workedUp?: boolean;
};

/** How she rated the same movement in another workout: the gym for a home day, and so on. */
export type Felt = { at: number; effort: Effort };

export type ProgressCtx = {
	pattern: Pattern;
	level: EquipLevel;
	ladder: Rung[];
	/** Calibration start (§6.3): rung from the activity tier, sets from the answers. */
	startRank: number;
	startSets: number;
	/** Amber flag on the pattern's region, or light/pregnancy/early-postpartum mode: reps only. */
	conservative: boolean;
	/** Energy trend low or the week's completion under 70 %: no advances this week (§6.4). */
	hold: boolean;
	/**
	 * Her answers put her at the bottom (inactive tier, not 65+ on a lower-body pattern): an easy
	 * first calibration at the top of the range moves two rungs instead of one.
	 */
	fastStart?: boolean;
	/** She passed the pattern's start test: a first dumbbell weight may be the heavier one. */
	tested?: boolean;
	/** Pain somewhere: every first weight is her lightest pair. */
	lightest?: boolean;
	/** Her bands, light → heavy. */
	bands: readonly string[];
	/** Dumbbells she owns, kg (home levels); empty = any step. */
	dumbbellsKg: readonly number[];
	/** Gym: this is the second of the two versions that take turns. */
	second?: boolean;
	/** Ratings of the same movement in other workouts, oldest first. */
	elsewhere?: readonly Felt[];
	/** Gym: when she last trained anything at all. */
	trainedAt?: number;
	/** Gym: where her days begin and end; breaks are counted in calendar days. */
	tz?: string;
	loadOf: (exerciseId: string) => LoadKind;
	now: number;
};

const DAY = 86_400_000;
const [LO, HI] = HEALTH.repRange;
const timed = (r: Rung) => Boolean(r.iso || r.carry);
const holdTop = (r: Rung) => (r.carry ? HEALTH.carryS[1] : HEALTH.holdRange[1]);
const holdStart = (r: Rung) =>
	r.carry ? HEALTH.carryS[0] : HEALTH.holdRange[0];

function at(ctx: ProgressCtx, rank: number) {
	const r = Math.max(0, Math.min(rank, ctx.ladder.length - 1));
	return { rank: r, rung: ctx.ladder[r] as Rung };
}

/** Her own weights, where the plan picks from them; at the gym she picks the weight. */
const ownKg = (ctx: ProgressCtx) =>
	ctx.level === "gym" ? [] : [...ctx.dumbbellsKg].sort((a, b) => a - b);

/**
 * A new rung starts on her lightest band, or on a first weight from her dumbbells (calibration
 * moves it from there); kept conservative, with pain or after a break, on the lightest.
 */
function startLoad(
	ctx: ProgressCtx,
	rung: Rung,
	lightest = ctx.conservative || ctx.lightest === true,
): Pick<PatternState, "band" | "loadKg"> {
	const kind = ctx.loadOf(rung.ex).kind;
	const kg = ownKg(ctx);
	return {
		band: kind === "band" ? (ctx.bands[0] ?? null) : null,
		loadKg:
			kind === "kg" && kg.length > 0
				? lightest
					? (kg[0] as number)
					: startKg(ctx.pattern, kg, ctx.tested === true)
				: null,
	};
}

function initial(ctx: ProgressCtx): PatternState {
	const { rank, rung } = at(ctx, ctx.startRank);
	return {
		pattern: ctx.pattern,
		level: ctx.level,
		rank,
		rung,
		sets: ctx.startSets,
		repMin: LO,
		repMax: HI,
		target: timed(rung) ? holdStart(rung) : HI,
		tempo: rung.tempo ?? null,
		...startLoad(ctx, rung),
		reason: "CALIBRATE",
		calibrating: true,
		atTop: 0,
		misses: 0,
		justAdvanced: false,
		lastAt: null,
		backRank: null,
		exposures: 0,
	};
}

function toRung(ctx: ProgressCtx, s: PatternState, rank: number): PatternState {
	const n = at(ctx, rank);
	return {
		...s,
		...n,
		tempo: n.rung.tempo ?? null,
		repMax: HI,
		target: timed(n.rung) ? holdStart(n.rung) : LO,
		...startLoad(ctx, n.rung),
		atTop: 0,
		misses: 0,
	};
}

/**
 * A swap she chose (same or easier rung): the session uses that rung with its own target and
 * load, not the planned rung's. Progress itself still comes from what she logs.
 */
export function swapTo(
	ctx: ProgressCtx,
	s: PatternState,
	rank: number,
	exposures: readonly Exposure[] = [],
): PatternState {
	if (rank === s.rank) return s;
	// At the gym every exercise keeps its own weight: what she last did on it.
	if (gymStart(ctx.level, ctx.ladder) >= 0) {
		const to = gymExercise(ctx, rank, exposures);
		return to.exposures > 0 ? to : { ...to, reason: "SWAPPED" };
	}
	return { ...toRung(ctx, s, rank), justAdvanced: false, reason: "SWAPPED" };
}

/** One step down: a lighter pair of her own on the same exercise, else the step below. */
function stepDown(ctx: ProgressCtx, s: PatternState): PatternState {
	const now = s.loadKg;
	const lighter =
		now != null && ctx.loadOf(s.rung.ex).kind === "kg"
			? ownKg(ctx).filter((k) => k < now)
			: [];
	const down = toRung(
		ctx,
		s,
		lighter.length > 0 ? s.rank : prevStep(ctx.ladder, s.rank),
	);
	return lighter.length > 0 ? { ...down, loadKg: Math.max(...lighter) } : down;
}

/**
 * After a long break: the rung just below, the in-between variations too, but not above
 * where she came from, on the lightest band or pair, with starting sets (§6.3).
 */
function reenter(ctx: ProgressCtx, s: PatternState): PatternState {
	const down = toRung(ctx, s, Math.min(s.rank - 1, s.backRank ?? s.rank));
	return {
		...down,
		...startLoad(ctx, down.rung, true),
		sets: ctx.startSets,
		reason: "REENTRY",
	};
}

/**
 * The rung of a logged exercise. Some are on the ladder more than once (plain, slow, paused) and
 * the log doesn't say which: the one nearest where she was, at or below it.
 */
function rungOf(ctx: ProgressCtx, from: number, exerciseId: string): number {
	const at = ctx.ladder.findLastIndex(
		(r, i) => i <= from && r.ex === exerciseId,
	);
	return at >= 0 ? at : ctx.ladder.findIndex((r) => r.ex === exerciseId);
}

/** The next weight up, and whether it is a small step for this movement. */
function nextLoad(
	ctx: ProgressCtx,
	s: PatternState,
): { kg: number; small: boolean } | null {
	const load = ctx.loadOf(s.rung.ex);
	const now = s.loadKg;
	if (load.kind !== "kg" || now == null) return null;
	const own = ownKg(ctx);
	const kg = own.length > 0 ? own.find((k) => k > now) : now + load.step;
	if (kg == null) return null;
	// A fixed home set jumps in kilos, not per cent. Legs and hips already lift most of her body,
	// so up to 5 kg more per hand is little there; for the arms it can be twice the weight.
	const most = isLower(ctx.pattern) || ctx.pattern === "carry" ? 5 : 2;
	return {
		kg,
		small:
			kg / Math.max(now, 0.5) <= 1.2 || (own.length > 0 && kg - now <= most),
	};
}

function addLoad(s: PatternState, kg: number): PatternState {
	// After a big jump the easier levers start over.
	const big = kg / Math.max(s.loadKg ?? kg, 0.5) > 1.2;
	return {
		...s,
		...(big ? { repMax: HI, tempo: s.rung.tempo ?? null } : {}),
		loadKg: kg,
		target: timed(s.rung) ? holdStart(s.rung) : s.repMin,
		reason: "ADD_LOAD",
	};
}

/** `easy`: she said so at the top of the range, so a heavier pair needn't wait for the rest. */
function advance(
	ctx: ProgressCtx,
	s: PatternState,
	easy: boolean,
): PatternState {
	const load = ctx.loadOf(s.rung.ex);
	const up = { atTop: 0, misses: 0, justAdvanced: true };
	const next = nextLoad(ctx, s);
	if (next?.small) return { ...addLoad(s, next.kg), ...up };
	if (load.kind === "band" && s.band != null) {
		const i = ctx.bands.indexOf(s.band);
		const band = i >= 0 ? ctx.bands[i + 1] : undefined;
		if (band)
			return { ...s, ...up, band, target: s.repMin, reason: "NEXT_BAND" };
	}
	const rank = nextStep(ctx.ladder, s.rank);
	if (rank < ctx.ladder.length)
		return { ...toRung(ctx, s, rank), ...up, reason: "NEXT_VARIATION" };
	// A big jump on a fixed home set waits for 20 reps and slow lowering, unless 20 are easy.
	if (next && s.repMax >= HEALTH.repCap && (easy || s.tempo))
		return { ...addLoad(s, next.kg), ...up };
	if (s.repMax < HEALTH.repCap)
		return {
			...s,
			...up,
			repMax: HEALTH.repCap,
			target: easy ? HEALTH.repCap : HI + 1,
			reason: "REP_CAP_20",
		};
	if (!s.tempo)
		return {
			...s,
			...up,
			tempo: "3-1-1",
			target: s.repMin,
			reason: "SLOW_LOWERING",
		};
	if (s.sets < HEALTH.setsMax)
		return { ...s, ...up, sets: s.sets + 1, reason: "ADD_SET" };
	return { ...s, atTop: 0, reason: "TOP_OF_LADDER" };
}

/** Reasons that are a step up. */
const ADVANCES: ReadonlySet<Reason> = new Set([
	"NEXT_VARIATION",
	"NEXT_BAND",
	"ADD_LOAD",
	"ADD_SET",
	"REP_CAP_20",
	"SLOW_LOWERING",
	"CALIBRATE_UP",
]);

/** The last rating from another workout between two times she did this one. */
const feltBetween = (ctx: ProgressCtx, from: number, to: number) =>
	ctx.elsewhere?.findLast((f) => f.at > from && f.at < to)?.effort ?? null;

/** One exposure applied to the state (§6.3 `next_pattern`). */
export function step(
	ctx: ProgressCtx,
	prev: PatternState,
	e: Exposure,
): PatternState {
	let s: PatternState = {
		...prev,
		exposures: prev.exposures + 1,
		lastAt: e.at,
	};
	if (prev.lastAt != null && e.at - prev.lastAt >= HEALTH.reentryDays * DAY)
		s = reenter(ctx, s);
	// The exercise she did decides the rung (a swap or a custom exercise keeps the slot's rung).
	const done = rungOf(ctx, s.rank, e.exerciseId);
	if (done >= 0 && done !== s.rank)
		s = { ...toRung(ctx, s, done), justAdvanced: false };
	s.backRank = s.rank;
	const load = ctx.loadOf(s.rung.ex);
	if (e.band && load.kind === "band") s.band = e.band;
	if (e.kg != null && load.kind === "kg") s.loadKg = e.kg;
	const effort = e.effort ?? "good";
	const values = timed(s.rung) ? e.seconds : e.reps;
	if (values.length === 0) return s;
	const weakest = Math.min(...values);
	const noAdvance = ctx.conservative;

	if (s.calibrating) {
		s.calibrating = false;
		if (!timed(s.rung) && weakest < 5)
			return { ...stepDown(ctx, s), reason: "CALIBRATE_DOWN" };
		if (!noAdvance && !timed(s.rung) && weakest >= HI && effort === "easy") {
			// On her own dumbbells: the next pair, else the next step.
			if (s.loadKg != null && ownKg(ctx).length > 0) {
				const n = advance(ctx, s, true);
				return n.rank === s.rank ? n : { ...n, reason: "CALIBRATE_UP" };
			}
			const one = nextStep(ctx.ladder, s.rank);
			const two = nextStep(ctx.ladder, one);
			const loaded = ctx.ladder[two];
			// Two steps from the bottom, but never past the movement itself onto a weight.
			const fast =
				ctx.fastStart &&
				s.reason === "CALIBRATE" &&
				loaded != null &&
				ctx.loadOf(loaded.ex).kind !== "kg";
			return {
				...toRung(ctx, s, fast ? two : one),
				backRank: fast ? one : s.rank,
				justAdvanced: true,
				reason: "CALIBRATE_UP",
			};
		}
		return timed(s.rung)
			? {
					...s,
					target: Math.min(weakest + HEALTH.holdStep, holdTop(s.rung)),
					reason: "ADD_TIME",
				}
			: { ...s, target: Math.min(weakest + 1, s.repMax), reason: "ADD_REP" };
	}

	if (timed(s.rung)) {
		const top = holdTop(s.rung);
		const atTop = weakest >= top && (effort === "easy" || effort === "good");
		s.atTop = atTop ? s.atTop + 1 : 0;
		if (!noAdvance && (s.atTop >= 2 || (atTop && effort === "easy"))) {
			const next = nextLoad(ctx, s);
			if (next?.small)
				return { ...addLoad(s, next.kg), atTop: 0, justAdvanced: true };
			const rank = nextStep(ctx.ladder, s.rank);
			if (rank < ctx.ladder.length)
				return {
					...toRung(ctx, s, rank),
					justAdvanced: true,
					reason: "NEXT_VARIATION",
				};
			if (s.sets < HEALTH.setsMax)
				return { ...s, atTop: 0, sets: s.sets + 1, reason: "ADD_SET" };
			return { ...s, target: top, reason: "TOP_OF_LADDER" };
		}
		return {
			...s,
			justAdvanced: false,
			target: Math.min(
				Math.max(weakest, holdStart(s.rung)) + HEALTH.holdStep,
				top,
			),
			reason: noAdvance && atTop ? "CONSERVATIVE" : "ADD_TIME",
		};
	}

	const atTop = weakest >= s.repMax && (effort === "easy" || effort === "good");
	s.atTop = atTop ? s.atTop + 1 : 0;
	if (noAdvance) {
		// Reps only, up to the 20-rep cap; no rung, band or load changes.
		const cap = HEALTH.repCap;
		return {
			...s,
			repMax: cap,
			target: Math.min(weakest + 1, cap),
			reason: weakest >= cap ? "CONSERVATIVE" : "ADD_REP",
		};
	}
	if (s.atTop >= 2 || (atTop && effort === "easy"))
		return advance(ctx, s, effort === "easy");
	if (
		weakest < s.repMin &&
		(effort === "hard" || effort === "couldnt_finish")
	) {
		const misses = s.misses + 1;
		if (misses >= 2 && s.justAdvanced)
			return {
				...stepDown(ctx, s),
				tempo: "3-1-1",
				justAdvanced: false,
				reason: "RUNG_TOO_HARD",
			};
		return { ...s, misses, target: s.repMin, reason: "REPEAT" };
	}
	return {
		...s,
		misses: 0,
		justAdvanced: false,
		target: Math.min(Math.max(weakest + 1, s.repMin), s.repMax),
		reason: "ADD_REP",
	};
}

/**
 * Her request for the harder version: exactly one rung above where the slot is, never while it
 * is kept conservative (a request the ladder no longer matches is ignored). The new rung starts
 * with a calibration, and the request counts as activity for the re-entry rule.
 */
export function bump(ctx: ProgressCtx, s: PatternState, b: Bump): PatternState {
	if (ctx.conservative) return s;
	// The next rung by position (tempo rungs repeat their exercise), or a variation on the way
	// to the next step: a request from before they were passed by still counts.
	let rank = s.rank + 1;
	const last = nextStep(ctx.ladder, s.rank);
	while (rank <= last && ctx.ladder[rank]?.ex !== b.exerciseId) rank += 1;
	if (rank > last) return s;
	const n = toRung(ctx, s, rank);
	return {
		...n,
		target: timed(n.rung) ? holdStart(n.rung) : HI,
		calibrating: true,
		justAdvanced: false,
		reason: "HARDER",
		lastAt: Math.max(s.lastAt ?? b.at, b.at),
	};
}

// --- the gym ---
// One main exercise per slot and more weight on it. The exercise only changes when she changes it
// (a swap, or the harder version), so each is replayed from its own logs.

const GYM = {
	reps: [8, 12] as const,
	/** The small machines for the hips and the back of the thigh. */
	extraReps: [12, 15] as const,
	/** A next weight this much heavier waits for 15 reps (arms and small machines only). */
	bigJump: 1.25,
	/** "Easy" while she is finding her weight: that much more, and more for hip thrust and squat. */
	easyUp: 0.15,
	easyUpBig: 0.25,
	/** Too heavy: that much less, the first time and after. */
	downFirst: 0.2,
	down: 0.1,
	/** "Easy" only makes those bigger steps this many times. */
	findings: 3,
	/**
	 * Days away from an exercise before its weight stays, then goes down. With one gym day a week
	 * an exercise of one version comes every 14 days, so that is no break; two missed gym days
	 * are one, also when she comes back a day or two early. `all`: days since she trained anything.
	 */
	same: { exercise: 18, all: HEALTH.reentryDays },
	lighter: { exercise: 42, all: 28 },
	/** Away from an exercise this long: back to its first weight. */
	over: 84,
	/**
	 * From the dumbbells to the bar: all the reps at this much per hand (two of 10 are the bar),
	 * and after a bar that was too heavy at this much more than was lifted on them before.
	 */
	barAgain: { kg: 12, more: 1.25 },
	/** The first dumbbells after a bar that was too heavy: this part of it, in two hands. */
	afterBar: 0.8,
	/** Worked up: this many sessions over at least this many days. */
	workedUp: { sessions: 3, days: 14 },
};

const isExtra = (p: Pattern) => p === "abduct" || p === "legcurl";

/** The hardest rung a swap may go to: where she is, and at the gym always back to the main one. */
export const swapTop = (
	level: EquipLevel,
	ladder: readonly Rung[],
	rank: number,
) => Math.max(rank, gymStart(level, ladder));

/** Said to be good or easy, or nothing said. */
const wentWell = (e: Exposure) =>
	(e.effort ?? "good") === "good" || e.effort === "easy";

/**
 * Too few reps, or under the range and not easy: the weight was too much. A saved workout has its
 * own rep range, so there it is too much when the reps done and left don't reach the range here
 * (without a rating: the reps done).
 */
const tooHardIn = (e: Exposure, lo: number) => {
	const weakest = Math.min(...e.reps);
	return (
		weakest < 5 ||
		(weakest < lo && !wentWell(e)) ||
		(e.outside === true &&
			(e.most ?? (e.effort == null ? weakest : Infinity)) < GYM.reps[0])
	);
};

/** The plan's own exercise in a version: the deadlift is the barbell once it is ticked. */
const planRank = (ctx: ProgressCtx, second = false) => {
	const bar = ctx.tested ? ctx.ladder.findIndex((r) => r.ticked) : -1;
	return bar >= 0 ? bar : gymStart(ctx.level, ctx.ladder, second);
};

/** The two versions' own exercises count as one here: doing either is following the plan. */
const PLAN = -1;

/**
 * The exercise the slot is on: the version's own, unless she asked for another or put the same
 * other one in two sessions in a row. Once is a busy machine, that day only. Two sessions back on
 * the plan's own end it the same way. What an older plan gave is no choice.
 *
 * The deadlift stays with the dumbbells until she chooses the bar or has clearly grown to it
 * (`back`) in two cases: the empty bar, or less, was too heavy (`out`), or the plan's last
 * deadlifts were light dumbbells and the bar is long ago or never was: a light plan or pain that
 * is over is no reason to jump to 20 kg. Dumbbells at the ticked start weight or more, from when
 * the plan had no bar, hold nobody.
 */
function gymRank(
	ctx: ProgressCtx,
	exposures: readonly Exposure[],
	bumps: readonly Bump[],
): { rank: number; out?: number; back?: number } {
	const own = planRank(ctx, ctx.second);
	const top = planRank(ctx);
	const plans = [top, planRank(ctx, true)];
	const keyOf = (ex: string) => {
		const at = ctx.ladder.findIndex((r) => r.ex === ex);
		return plans.includes(at) ? PLAN : at;
	};
	const bar = ctx.ladder.find((r) => r.ticked)?.ex;
	const light = ctx.ladder.find((r) => r.main);
	const [careful, start] = light?.kg ?? [0, 0];
	/** What was done per session. */
	const days = new Map<number, Exposure[]>();
	for (const e of exposures)
		if (e.reps.length > 0) days.set(e.at, [...(days.get(e.at) ?? []), e]);
	let chosen = PLAN;
	let row = null as { key: number; n: number } | null;
	/** The bar that was too heavy, until the dumbbells are in use. */
	let out: number | undefined;
	let back: number | undefined;
	/** The most lifted on the dumbbells, and the last time with the bar. */
	let had = 0;
	let barAt = Number.NEGATIVE_INFINITY;
	type Ready = { kg: number; reps: number };
	/** What it takes on the dumbbells to go back to the bar; null: only her choice. */
	let ready: Ready | null = null;
	/** The plan's last deadlift was with light dumbbells: the same, should they stay. */
	let low: Ready | null = null;
	const choose = (key: number, until: Ready | null = null) => {
		chosen = key;
		row = null;
		ready = until;
		low = null;
	};
	const settle = (at: number) => {
		const off = localDay(at, ctx.tz) - localDay(Math.max(barAt, 0), ctx.tz);
		if (
			low &&
			light &&
			chosen === PLAN &&
			ctx.ladder[top]?.ticked &&
			off >= GYM.lighter.exercise
		)
			choose(keyOf(light.ex), low);
	};
	const events = [
		...bumps.map((b) => ({ at: b.at, ask: b.exerciseId, did: [] })),
		...[...days].map(([at, did]) => ({ at, ask: null, did })),
	].sort(
		(x, y) => x.at - y.at || Number(y.ask != null) - Number(x.ask != null),
	);
	for (const ev of events) {
		settle(ev.at);
		if (ev.ask != null) {
			const at = ctx.ladder.findIndex((r) => r.ex === ev.ask);
			const from = chosen === PLAN ? own : chosen;
			if (ctx.conservative || at <= from || at > Math.max(from, top) + 1)
				continue;
			choose(keyOf(ev.ask));
			continue;
		}
		const bars = ev.did.filter((e) => bar && e.exerciseId === bar);
		const lighter = ev.did.filter((e) => bar && e.exerciseId === light?.ex);
		had = Math.max(had, ...lighter.map((e) => e.kg ?? 0));
		const failed = bars
			.filter((e) => tooHardIn(e, GYM.reps[0]))
			.map((e) => e.kg || BAR_KG)
			.filter((kg) => kg <= BAR_KG);
		if (light && failed.length > 0) {
			choose(keyOf(light.ex), {
				kg: Math.max(GYM.barAgain.kg, had * GYM.barAgain.more),
				reps: GYM.reps[1],
			});
			out = Math.min(out ?? BAR_KG, ...failed);
			continue;
		}
		if (lighter.some((e) => !e.outside)) out = undefined;
		const did = (e: Exposure, { kg, reps }: Ready) =>
			(e.kg ?? 0) >= kg && Math.min(...e.reps) >= reps && wentWell(e);
		const until = ready as Ready | null;
		if (chosen !== PLAN && until) {
			const grown = lighter.some((e) => !e.outside && did(e, until));
			if (grown) back = ev.at;
			// The bar done well in a saved workout says it too.
			const shown = { kg: BAR_KG, reps: GYM.reps[0] };
			if (grown || bars.some((e) => e.outside && did(e, shown))) choose(PLAN);
		}
		if (bars.length > 0) {
			barAt = ev.at;
			low = null;
		} else
			for (const e of lighter) {
				if (e.outside || e.replaced || !e.kg) continue;
				const few = e.kg * 2 <= BAR_KG && tooHardIn(e, GYM.reps[0]);
				if (e.kg <= careful) low = { ...GYM.barAgain, reps: GYM.reps[1] };
				else
					low = e.kg < start || few ? { kg: start, reps: GYM.reps[0] } : null;
			}
		const keys = new Set<number>();
		for (const e of ev.did) {
			// One without weight (a bridge on the floor) stands in for a day; it is no new level.
			const rung = ctx.ladder.find((r) => r.ex === e.exerciseId);
			if (e.outside || !rung?.kg) continue;
			const key = keyOf(e.exerciseId);
			if (e.replaced || key === chosen) keys.add(key);
		}
		const [key] = keys;
		if (key == null) continue;
		if (keys.size > 1 || key === chosen) {
			row = null;
			continue;
		}
		row = { key, n: row?.key === key ? row.n + 1 : 1 };
		if (row.n >= 2) choose(key);
	}
	settle(ctx.now);
	return { rank: chosen === PLAN ? own : chosen, out, back };
}

/** One exercise at the gym, from what she has logged on it. */
function gymExercise(
	ctx: ProgressCtx,
	rank: number,
	exposures: readonly Exposure[],
): PatternState {
	const rung = ctx.ladder[rank] as Rung;
	const load = ctx.loadOf(rung.ex);
	const step = rung.step ?? (load.kind === "kg" ? load.step : 0);
	const [lo, hi] = isExtra(ctx.pattern) ? GYM.extraReps : GYM.reps;
	const light = ctx.conservative || ctx.lightest === true;
	const big = ctx.pattern === "squat" || ctx.pattern === "glute";
	const floor = rung.bar ? BAR_KG : step;
	// On the legs and hips her own body is most of what moves, so a step there is a small one.
	const top = (kg: number | null) =>
		kg != null && !isLower(ctx.pattern) && (kg + step) / kg > GYM.bigJump
			? 15
			: hi;
	const up = (kg: number, part: number) =>
		Math.max(kg + step, Math.floor((kg * (1 + part)) / step) * step);
	const down = (kg: number, part: number) =>
		Math.max(
			Math.min(floor, kg),
			Math.min(kg - step, Math.floor((kg * (1 - part)) / step) * step),
		);

	const first = rung.kg ? rung.kg[ctx.tested && !light ? 1 : 0] : null;
	let s: PatternState = {
		pattern: ctx.pattern,
		level: ctx.level,
		rank,
		rung,
		sets: ctx.startSets,
		repMin: lo,
		repMax: rung.kg ? top(first) : 15,
		target: isExtra(ctx.pattern) ? lo : lo + 2,
		tempo: null,
		band: null,
		loadKg: first,
		reason: rung.ticked ? "EMPTY_BAR" : rung.kg ? "FIND_WEIGHT" : "CALIBRATE",
		calibrating: true,
		atTop: 0,
		misses: 0,
		justAdvanced: false,
		lastAt: null,
		backRank: null,
		exposures: 0,
	};
	/** A new weight: the harder the step, the fewer reps to begin with. */
	const at = (kg: number, reason: Reason): PatternState => {
		const max = top(kg);
		const much = kg / Math.max(s.loadKg ?? kg, 0.5) > 1.2;
		return {
			...s,
			loadKg: kg,
			repMax: max,
			target: reason !== "ADD_LOAD" || much ? lo : max - 2,
			reason,
		};
	};

	const own = exposures.filter((e) => e.exerciseId === rung.ex && !e.old);
	// What she lifts elsewhere gives the first weight, but not where the plan is kept light.
	const logs = light ? own.filter((e) => !e.outside) : own;
	const days = (from: number, to: number) =>
		localDay(to, ctx.tz) - localDay(from, ctx.tz);
	let since: number | null = null;
	/** The weight she last had in her hands. */
	let last: number | null = null;
	/** She has done it in the plan since the last long break. */
	let inPlan = false;
	/** The last time went well enough for more work. */
	let well = false;
	for (const e of logs) {
		if (e.reps.length === 0) continue;
		const back =
			s.lastAt != null && days(s.lastAt, e.at) >= GYM.lighter.exercise;
		const weakest = Math.min(...e.reps);
		const effort = e.effort ?? "good";
		const fine = wentWell(e);
		const tooHard = tooHardIn(e, lo);
		const planned = s.loadKg;
		const kg = e.kg || planned;
		if (rung.kg && kg != null && planned != null) {
			// Without a weight nobody knows what it was: nothing to build on, only to ease from.
			if (!e.kg && (!tooHard || back)) continue;
			// Once the plan has her weight, a lighter workout elsewhere says nothing about it, and
			// nor does a heavier one that was too much.
			if (
				e.outside &&
				inPlan &&
				!back &&
				(tooHard ? kg > planned : kg < planned)
			) {
				if (!tooHard && last != null && kg >= last) s.lastAt = e.at;
				continue;
			}
		}
		if (since == null || back) {
			since = e.at;
			s.calibrating = true;
			inPlan = false;
		}
		s = { ...s, lastAt: e.at, exposures: s.exposures + 1 };
		inPlan ||= !e.outside;
		well = fine && !tooHard;
		if (!rung.kg || kg == null) {
			s = {
				...s,
				target: Math.min(weakest + 1, HEALTH.repCap),
				reason: weakest >= HEALTH.repCap ? "REPEAT" : "ADD_REP",
			};
			continue;
		}
		s.loadKg = kg;
		last = kg;
		s.repMax = top(kg);
		const clamp = (n: number) => Math.max(lo, Math.min(n, s.repMax));
		if (e.outside && !tooHard) {
			s = { ...s, target: clamp(weakest), reason: "REPEAT" };
			continue;
		}
		const finding = s.calibrating;
		// "Easy" means the search goes on; anything else has found it.
		s.calibrating =
			finding && !tooHard && effort === "easy" && s.exposures < GYM.findings;
		if (tooHard) {
			const less = down(kg, finding ? GYM.downFirst : GYM.down);
			s = at(less, less < kg ? "LESS_LOAD" : "REPEAT");
		} else if (ctx.conservative) {
			// Reps only, no heavier weight.
			s = {
				...s,
				repMax: 15,
				target: Math.max(lo, Math.min(weakest + 1, 15)),
				reason: weakest >= 15 ? "CONSERVATIVE" : "ADD_REP",
			};
		} else if (
			finding &&
			effort === "easy" &&
			weakest >= (s.repMax > hi ? s.repMax : lo)
		) {
			s = at(up(kg, big ? GYM.easyUpBig : GYM.easyUp), "ADD_LOAD");
		} else if (fine && weakest >= s.repMax) {
			s = at(kg + step, "ADD_LOAD");
		} else {
			s = {
				...s,
				target: clamp(fine ? weakest + 2 : weakest),
				reason: fine ? "MORE_REPS" : "REPEAT",
			};
		}
	}
	if (s.lastAt == null) return s;

	// A low-energy week, or pain anywhere, stays on the last weight.
	const stay = ctx.hold && s.reason === "ADD_LOAD" && last != null;
	const sameAgain = (reason: Reason, target: number): PatternState => ({
		...s,
		loadKg: last == null ? s.loadKg : Math.min(last, s.loadKg ?? last),
		target,
		reason,
	});
	if (stay) s = { ...sameAgain("HOLD", hi), repMax: top(last) };
	const seen = s.lastAt as number;
	// How it felt at home since. The weight follows what she does on the machine: home days come
	// more often and would otherwise stop it. So easy is one more rep, and hard only makes a big
	// next step a small one.
	const felt = feltBetween(ctx, seen, ctx.now);
	if (felt === "easy" && !light && !ctx.hold) {
		if (s.reason === "MORE_REPS" && s.target < s.repMax)
			s = { ...s, target: s.target + 1, reason: "EASY_ELSEWHERE" };
	} else if (felt === "hard" || felt === "couldnt_finish") {
		const one = (last ?? 0) + step;
		if (s.reason === "ADD_LOAD" && last && (s.loadKg ?? 0) > one)
			s = { ...s, loadKg: one, repMax: top(one), reason: "HARD_ELSEWHERE" };
	}
	const off = days(seen, ctx.now);
	const idle = days(Math.max(ctx.trainedAt ?? 0, seen), ctx.now);
	const away = (d: { exercise: number; all: number }) =>
		off >= d.exercise || idle >= d.all;
	if (away(GYM.same)) {
		s = sameAgain("REENTRY", lo);
		if (s.loadKg != null && first != null && away(GYM.lighter)) {
			const anew = off >= GYM.over || light;
			s.loadKg = anew
				? Math.min(first, s.loadKg)
				: down(s.loadKg, GYM.downFirst);
		}
		s.repMax = top(s.loadKg);
	}
	s.workedUp =
		well &&
		!ctx.conservative &&
		!ctx.hold &&
		!away(GYM.lighter) &&
		s.exposures >= GYM.workedUp.sessions &&
		days(since as number, ctx.now) >= GYM.workedUp.days;
	if (s.workedUp) s.sets = Math.max(s.sets, 2);
	return s;
}

function replayGym(
	ctx: ProgressCtx,
	exposures: readonly Exposure[],
	bumps: readonly Bump[],
): PatternState {
	const { rank, out, back } = gymRank(ctx, exposures, bumps);
	const s = gymExercise(ctx, rank, exposures);
	// Said until it has been done at the gym; a home day with the same dumbbells doesn't count.
	const notSince = (at: number) =>
		!exposures.some(
			(e) => e.at > at && !e.outside && e.exerciseId === s.rung.ex,
		);
	if (out && s.rung.main) {
		const load = ctx.loadOf(s.rung.ex);
		const step = load.kind === "kg" ? load.step : 1;
		const most = Math.floor((out * GYM.afterBar) / 2 / step) * step;
		const kg = Math.min(s.loadKg ?? most, Math.max(step, most));
		return { ...s, loadKg: kg, reason: "BAR_TOO_HEAVY" };
	}
	if (back != null && s.rung.ticked && notSince(back))
		return { ...s, reason: "NEXT_VARIATION" };
	const asked = bumps.some((b) => b.exerciseId === s.rung.ex);
	return asked && s.exposures === 0 ? { ...s, reason: "HARDER" } : s;
}

type Moved = { s: PatternState; why: Reason | null };

/**
 * One exposure at home together with how the same movement felt in another workout after it.
 * Easy there counts a good session at the top of the range as the second one, else it is one more
 * rep; hard there keeps the step, or the reps, for one more session (`waited`: it did so last
 * time, and never twice in a row, or a hard gym day a week would stop the home days). Her own
 * clear answer here says more. It is part of the replay, so what follows builds on it: a step is
 * only brought forward when the log can show it (another exercise, weight or band), and it only
 * counts if it is what she did next (`after`), as pain or a low week may have kept her from it.
 */
function stepFelt(
	ctx: ProgressCtx,
	prev: PatternState,
	e: Exposure,
	felt: Effort | null,
	waited: boolean,
	after: Exposure | undefined,
): Moved {
	const s = step(ctx, prev, e);
	const reps = s.reason === "ADD_REP" || s.reason === "ADD_TIME";
	if (felt === "easy" && !ctx.conservative) {
		if (e.effort === "hard" || e.effort === "couldnt_finish" || !reps)
			return { s, why: null };
		const sooner = step(ctx, { ...prev, atTop: Math.max(prev.atTop, 1) }, e);
		const other = (ex: string, kg: number | null, band: string | null) =>
			ex !== s.rung.ex ||
			(kg != null && kg !== s.loadKg) ||
			(band != null && band !== s.band);
		if (
			ADVANCES.has(sooner.reason) &&
			other(sooner.rung.ex, sooner.loadKg, sooner.band) &&
			(!after ||
				(after.exerciseId === sooner.rung.ex &&
					other(after.exerciseId, after.kg, after.band)))
		)
			return { s: sooner, why: "EASY_ELSEWHERE" };
		const [more, top] = timed(s.rung)
			? [HEALTH.holdStep, holdTop(s.rung)]
			: [1, s.repMax];
		const target = Math.min(s.target + more, top);
		return target > s.target
			? { s: { ...s, target }, why: "EASY_ELSEWHERE" }
			: { s, why: null };
	}
	if (felt !== "hard" && felt !== "couldnt_finish") return { s, why: null };
	if (waited || e.effort === "easy") return { s, why: null };
	if (ADVANCES.has(s.reason)) {
		const same = step(ctx, prev, { ...e, effort: "hard" });
		return { s: { ...same, atTop: 1 }, why: "HARD_ELSEWHERE" };
	}
	const did = Math.min(...(timed(s.rung) ? e.seconds : e.reps));
	const target = Math.max(did, timed(s.rung) ? holdStart(s.rung) : s.repMin);
	return reps && target < s.target
		? { s: { ...s, target }, why: "HARD_ELSEWHERE" }
		: { s, why: null };
}

/** The slot's state after all its exposures, as prescribed for a session starting `ctx.now`. */
export function replay(
	ctx: ProgressCtx,
	exposures: readonly Exposure[],
	bumps: readonly Bump[] = [],
): PatternState {
	if (ctx.ladder.length === 0) throw new Error(`empty ladder: ${ctx.pattern}`);
	if (gymStart(ctx.level, ctx.ladder) >= 0)
		return replayGym(ctx, exposures, bumps);
	let s = initial(ctx);
	// A request made during a session carries the session's start: it comes before what was
	// logged in that session.
	const events = [
		...bumps.map((b) => ({ at: b.at, b, e: null, after: undefined })),
		...exposures.map((e, i) => ({
			at: e.at,
			b: null,
			e,
			after: exposures[i + 1],
		})),
	].sort((x, y) => x.at - y.at || (x.b ? -1 : 0) - (y.b ? -1 : 0));
	const last = exposures.at(-1);
	let before = s;
	let why: Reason | null = null;
	for (const ev of events) {
		before = s;
		if (ev.b) {
			s = bump(ctx, s, ev.b);
			if (s !== before) why = null;
			continue;
		}
		// What comes after a request for the harder version is not about the session before it.
		const until = Math.min(
			ev.after?.at ?? ctx.now,
			...bumps.filter((b) => b.at > ev.at).map((b) => b.at),
		);
		const felt = feltBetween(ctx, ev.at, until);
		// Pain or a low week: nothing gets harder now.
		const stay = ev.e === last && (ctx.hold || ctx.lightest);
		({ s, why } = stepFelt(
			ctx,
			s,
			ev.e,
			stay && felt === "easy" ? null : felt,
			why === "HARD_ELSEWHERE",
			ev.after,
		));
	}
	// The weekly gate (§6.4): a low-energy or low-completion week holds the latest advance.
	if (ctx.hold && last && ADVANCES.has(s.reason))
		s = {
			...before,
			exposures: s.exposures,
			lastAt: s.lastAt,
			calibrating: false,
			reason: "HOLD",
		};
	else if (why) s = { ...s, reason: why };
	else if (s.reason === "CALIBRATE" && !timed(s.rung)) {
		// The first time at home, and it was hard elsewhere: fewer reps to begin with.
		const from = ctx.now - HEALTH.reentryDays * DAY;
		const felt = feltBetween(ctx, from, ctx.now);
		if (felt === "hard" || felt === "couldnt_finish")
			s = { ...s, target: LO + 2, reason: "HARD_ELSEWHERE" };
	}
	if (s.lastAt != null && ctx.now - s.lastAt >= HEALTH.reentryDays * DAY)
		s = reenter(ctx, s);
	return s;
}

/** Calibration start rung (§6.3): inactive rung 1, "some" rung 2, active rung 3; 65+ lower body one easier. */
export function startRank(
	tier: "inactive" | "some" | "active",
	pattern: Pattern,
	older: boolean,
): number {
	const base = tier === "inactive" ? 0 : tier === "some" ? 1 : 2;
	return Math.max(0, base - (older && isLower(pattern) ? 1 : 0));
}
