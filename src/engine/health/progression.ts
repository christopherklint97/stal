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
	/** Done outside this slot (a saved workout, a home day): it only tells what she lifts. */
	outside?: boolean;
	/** She put it in herself, in place of what the workout had. */
	swapped?: boolean;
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
	| "BAR_TOO_HEAVY";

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
	/** Gym: the highest rung they may swap to, above `rank` while they are off the barbell. */
	top?: number;
};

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
	/** Flat bench with all the reps at this weight: the incline press can take the empty bar. */
	inclineFrom: 27.5,
	/** The bar was too heavy: that much more on the lighter version than they had lifted by then. */
	readyAgain: 1.25,
	/** Worked up: this many sessions over at least this many days. */
	workedUp: { sessions: 3, days: 14 },
};

const isExtra = (p: Pattern) => p === "abduct" || p === "legcurl";

/** The hardest rung a swap may go to: where they are, and at the gym always back to the plan's own. */
export const swapTop = (s: PatternState) => Math.max(s.rank, s.top ?? -1);

/** Too few reps, or under the range and not easy: the weight was too much. */
const tooHardIn = (e: Exposure, lo: number) => {
	const weakest = Math.min(...e.reps);
	const fine = (e.effort ?? "good") === "good" || e.effort === "easy";
	return weakest < 5 || (weakest < lo && !fine);
};

/** A version's own exercise, its barbell lift when they have one (-1: none), and which it is now. */
type Own = {
	light: number;
	bar: number;
	onBar: boolean;
	/** The incline press is the weaker one: its bar waits until the flat bench says so. */
	waits: boolean;
	/** From this weight, all the reps done well, the lighter version goes back to the bar. */
	ready: number;
	/** The most they have lifted on the lighter version. */
	had: number;
	/** The same other one of the two this many sessions in a row. */
	row: number;
	/** When the empty bar was too heavy, or they had grown to it. */
	out?: number;
	back?: number;
};

function ownOf(ctx: ProgressCtx, second: boolean): Own {
	const light = gymStart(ctx.level, ctx.ladder, second);
	const kind = ctx.ladder[light]?.turn ? "turn" : "main";
	return {
		light,
		bar: ctx.tested ? ctx.ladder.findIndex((r) => r.barbell === kind) : -1,
		onBar: kind === "main",
		waits: kind === "turn",
		ready: Number.POSITIVE_INFINITY,
		had: 0,
		row: 0,
	};
}

/**
 * Bar or lighter version, after one more session. The empty bar too heavy: the lighter one from
 * the next time. Back when that has clearly grown to it, or by their choice: the other one put in
 * two sessions in a row (once is a busy rack, that day only).
 */
function follow(ctx: ProgressCtx, own: Own, es: readonly Exposure[]) {
	if (own.bar < 0) return;
	const [lo, hi] = GYM.reps;
	const of = (rank: number) =>
		es.filter(
			(e) => e.exerciseId === ctx.ladder[rank]?.ex && e.reps.length > 0,
		);
	const well = (e: Exposure, kg: number) =>
		(e.kg ?? 0) >= kg &&
		Math.min(...e.reps) >= hi &&
		((e.effort ?? "good") === "good" || e.effort === "easy");
	const bar = of(own.bar);
	const light = of(own.light).filter((e) => !e.outside);
	const at = es[0]?.at ?? 0;
	own.had = Math.max(own.had, ...of(own.light).map((e) => e.kg ?? 0));
	if (bar.some((e) => tooHardIn(e, lo) && (e.kg || BAR_KG) <= BAR_KG)) {
		// What they could lift already wasn't enough, so it takes clearly more than that.
		const ready = ctx.ladder[own.light]?.ready ?? Number.POSITIVE_INFINITY;
		own.ready = Math.max(ready, own.had * GYM.readyAgain);
		Object.assign(own, {
			onBar: false,
			waits: false,
			row: 0,
			out: at,
			back: undefined,
		});
	} else if (bar.length > 0 && light.length > 0) own.row = 0;
	else if (bar.length > 0) {
		own.row = own.onBar ? 0 : own.row + 1;
		if (own.row >= 2) Object.assign(own, { onBar: true, waits: false, row: 0 });
	} else if (light.length > 0 && own.onBar) {
		// What the plan itself had before is no choice against the bar.
		own.row = light.some((e) => e.swapped) ? own.row + 1 : 0;
		if (own.row >= 2)
			Object.assign(own, {
				onBar: false,
				row: 0,
				out: undefined,
				ready: Number.POSITIVE_INFINITY,
			});
	} else if (light.length > 0) {
		own.row = 0;
		if (light.some((e) => well(e, own.ready)))
			Object.assign(own, { onBar: true, back: at });
	}
	// Flat bench at a good bit over the bar is about the incline press with the empty one.
	const flat = ctx.ladder.find((r) => r.barbell === "main")?.ex;
	if (
		own.waits &&
		es.some(
			(e) =>
				e.exerciseId === flat && e.reps.length > 0 && well(e, GYM.inclineFrom),
		)
	)
		Object.assign(own, { onBar: true, waits: false });
}

/** The two versions' own exercises count as one here: doing either is following the plan. */
const PLAN = -1;

/**
 * The exercise the slot is on: the version's own, unless she asked for another or did the same
 * other one two sessions in a row. Once is a busy machine, that day only. Two sessions back on
 * the plan's own end it the same way.
 */
function gymRank(
	ctx: ProgressCtx,
	exposures: readonly Exposure[],
	bumps: readonly Bump[],
): { rank: number; own: Own; top: number } {
	const first = ownOf(ctx, false);
	const second = ownOf(ctx, true);
	// An exercise both versions have is one and the same.
	const owns = first.light === second.light ? [first] : [first, second];
	const own = ctx.second ? (owns[1] ?? first) : first;
	const top = Math.max(first.light, ...owns.map((o) => o.bar));
	const keyOf = (ex: string) => {
		const at = ctx.ladder.findIndex((r) => r.ex === ex);
		return owns.some((o) => o.light === at || o.bar === at) ? PLAN : at;
	};
	/** What was done per session. */
	const days = new Map<number, Exposure[]>();
	for (const e of exposures) days.set(e.at, [...(days.get(e.at) ?? []), e]);
	let chosen = PLAN;
	let row = null as { key: number; n: number } | null;
	const events = [
		...bumps.map((b) => ({ at: b.at, ask: b.exerciseId, did: null })),
		...[...days].map(([at, did]) => ({ at, ask: null, did })),
	].sort(
		(x, y) => x.at - y.at || Number(y.ask != null) - Number(x.ask != null),
	);
	for (const ev of events) {
		if (ev.ask != null) {
			const at = ctx.ladder.findIndex((r) => r.ex === ev.ask);
			const from = chosen === PLAN ? own.light : chosen;
			if (
				ctx.conservative ||
				at <= from ||
				at > Math.max(from + 1, top, first.light + 1)
			)
				continue;
			chosen = keyOf(ev.ask);
			row = null;
			for (const o of owns)
				if (o.bar === at)
					Object.assign(o, { onBar: true, waits: false, row: 0 });
			continue;
		}
		for (const o of owns) follow(ctx, o, ev.did);
		// A barbell they chose themselves gives way in the same manner.
		const on = ctx.ladder[chosen];
		if (
			on?.barbell &&
			ev.did.some(
				(e) =>
					e.exerciseId === on.ex &&
					e.reps.length > 0 &&
					tooHardIn(e, GYM.reps[0]) &&
					(e.kg || BAR_KG) <= BAR_KG,
			)
		) {
			chosen = PLAN;
			row = null;
			for (const o of owns) o.out = ev.at;
			continue;
		}
		const keys = new Set<number>();
		for (const e of ev.did) {
			// One without weight (a bridge on the floor) stands in for a day; it is no new level.
			const rung = ctx.ladder.find((r) => r.ex === e.exerciseId);
			if (e.outside || !rung?.kg) continue;
			const key = keyOf(e.exerciseId);
			// Where the plan has a barbell now, what an older plan gave them is no choice against it.
			if (own.bar >= 0 && key !== PLAN && key !== chosen && !e.swapped)
				continue;
			keys.add(key);
		}
		if (keys.size === 0) continue;
		const [key] = keys;
		if (key == null || keys.size > 1 || key === chosen) {
			row = null;
			continue;
		}
		row = { key, n: row?.key === key ? row.n + 1 : 1 };
		if (row.n >= 2) {
			chosen = key;
			row = null;
		}
	}
	const plan = own.bar >= 0 && own.onBar ? own.bar : own.light;
	return { rank: chosen === PLAN ? plan : chosen, own, top };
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
		reason: rung.barbell ? "EMPTY_BAR" : rung.kg ? "FIND_WEIGHT" : "CALIBRATE",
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

	const own = exposures.filter((e) => e.exerciseId === rung.ex);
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
		const fine = effort === "easy" || effort === "good";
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
	const held = ctx.hold && s.reason === "ADD_LOAD" && last != null;
	const sameAgain = (reason: Reason, target: number): PatternState => ({
		...s,
		loadKg: last == null ? s.loadKg : Math.min(last, s.loadKg ?? last),
		target,
		reason,
	});
	if (held) s = { ...sameAgain("HOLD", hi), repMax: top(last) };
	const seen = s.lastAt as number;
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
	const { rank, own, top } = gymRank(ctx, exposures, bumps);
	const s = { ...gymExercise(ctx, rank, exposures), top };
	// Not done at the gym since then: a home day with the same dumbbells doesn't count.
	const since = (at: number | undefined) =>
		at != null &&
		!exposures.some(
			(e) => e.at > at && !e.outside && e.exerciseId === s.rung.ex,
		);
	if (rank === own.light && since(own.out))
		return { ...s, reason: "BAR_TOO_HEAVY" };
	if (rank === own.bar && since(own.back))
		return { ...s, reason: "NEXT_VARIATION" };
	const asked = bumps.some((b) => b.exerciseId === s.rung.ex);
	return asked && s.exposures === 0 ? { ...s, reason: "HARDER" } : s;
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
		...bumps.map((b) => ({ at: b.at, b, e: null })),
		...exposures.map((e) => ({ at: e.at, b: null, e })),
	].sort((x, y) => x.at - y.at || (x.b ? -1 : 0) - (y.b ? -1 : 0));
	let before = s;
	for (const ev of events) {
		before = s;
		s = ev.b ? bump(ctx, s, ev.b) : step(ctx, s, ev.e as Exposure);
	}
	// The weekly gate (§6.4): a low-energy or low-completion week holds the latest advance.
	if (
		ctx.hold &&
		exposures.length > 0 &&
		[
			"NEXT_VARIATION",
			"NEXT_BAND",
			"ADD_LOAD",
			"ADD_SET",
			"REP_CAP_20",
			"SLOW_LOWERING",
			"CALIBRATE_UP",
		].includes(s.reason)
	)
		s = {
			...before,
			exposures: s.exposures,
			lastAt: s.lastAt,
			calibrating: false,
			reason: "HOLD",
		};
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
