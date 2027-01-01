// Progression for bodyweight, band and light-load work (research 05 §6.3): reps first, then a
// harder lever (next load, next band, next rung, 20-rep cap, slow lowering, one more set).
// State is not stored: it is replayed from the logged exposures of one pattern slot, so an
// edited or deleted workout simply changes the result.
import {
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
	| "HARDER";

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
): PatternState {
	if (rank === s.rank) return s;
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

/** The slot's state after all its exposures, as prescribed for a session starting `ctx.now`. */
export function replay(
	ctx: ProgressCtx,
	exposures: readonly Exposure[],
	bumps: readonly Bump[] = [],
): PatternState {
	if (ctx.ladder.length === 0) throw new Error(`empty ladder: ${ctx.pattern}`);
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
