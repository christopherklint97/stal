// Progression for bodyweight, band and light-load work (research 05 §6.3): reps first, then a
// harder lever (next load, next band, next rung, 20-rep cap, slow lowering, one more set).
// State is not stored: it is replayed from the logged exposures of one pattern slot, so an
// edited or deleted workout simply changes the result.
import type { Pattern, Rung } from "./ladders.ts";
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
	| { kind: "bw" }
	| { kind: "band" }
	| { kind: "kg"; step: number };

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

/** A new rung starts on her lightest band or dumbbell (calibration moves it from there). */
function startLoad(
	ctx: ProgressCtx,
	rung: Rung,
): Pick<PatternState, "band" | "loadKg"> {
	const kind = ctx.loadOf(rung.ex).kind;
	return {
		band: kind === "band" ? (ctx.bands[0] ?? null) : null,
		// At the gym she picks the weight; at home it's her lightest pair.
		loadKg:
			kind === "kg" && ctx.level !== "gym" && ctx.dumbbellsKg.length > 0
				? Math.min(...ctx.dumbbellsKg)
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

function advance(ctx: ProgressCtx, s: PatternState): PatternState {
	const load = ctx.loadOf(s.rung.ex);
	const up = { atTop: 0, misses: 0, justAdvanced: true };
	const kg = s.loadKg;
	if (load.kind === "kg" && kg != null) {
		const next =
			ctx.level !== "gym" && ctx.dumbbellsKg.length > 0
				? ([...ctx.dumbbellsKg].sort((a, b) => a - b).find((k) => k > kg) ??
					null)
				: kg + load.step;
		// A big jump on a fixed home set waits: reps to 20, tempo and a set come first.
		if (next != null && next / Math.max(kg, 0.5) <= 1.2)
			return {
				...s,
				...up,
				loadKg: next,
				target: s.repMin,
				reason: "ADD_LOAD",
			};
	}
	if (load.kind === "band" && s.band != null) {
		const i = ctx.bands.indexOf(s.band);
		const next = i >= 0 ? ctx.bands[i + 1] : undefined;
		if (next)
			return { ...s, ...up, band: next, target: s.repMin, reason: "NEXT_BAND" };
	}
	if (s.rank < ctx.ladder.length - 1)
		return { ...toRung(ctx, s, s.rank + 1), ...up, reason: "NEXT_VARIATION" };
	if (s.repMax < HEALTH.repCap)
		return {
			...s,
			...up,
			repMax: HEALTH.repCap,
			target: HI + 1,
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
	// Re-entry after a long break: one rung down, starting sets (§6.3).
	if (prev.lastAt != null && e.at - prev.lastAt >= HEALTH.reentryDays * DAY)
		s = {
			...toRung(ctx, s, prev.rank - 1),
			sets: ctx.startSets,
			reason: "REENTRY",
		};
	// The exercise she did decides the rung (a swap or a custom exercise keeps the slot's rung).
	const done =
		ctx.ladder[s.rank]?.ex === e.exerciseId
			? s.rank
			: ctx.ladder.findIndex((r) => r.ex === e.exerciseId);
	if (done >= 0 && done !== s.rank)
		s = { ...toRung(ctx, s, done), justAdvanced: false };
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
			return { ...toRung(ctx, s, s.rank - 1), reason: "CALIBRATE_DOWN" };
		if (!noAdvance && !timed(s.rung) && weakest >= HI && effort === "easy")
			return {
				...toRung(
					ctx,
					s,
					s.rank + (ctx.fastStart && s.reason === "CALIBRATE" ? 2 : 1),
				),
				justAdvanced: true,
				reason: "CALIBRATE_UP",
			};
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
			if (s.rank < ctx.ladder.length - 1)
				return {
					...toRung(ctx, s, s.rank + 1),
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
	if (s.atTop >= 2 || (atTop && effort === "easy")) return advance(ctx, s);
	if (
		weakest < s.repMin &&
		(effort === "hard" || effort === "couldnt_finish")
	) {
		const misses = s.misses + 1;
		if (misses >= 2 && s.justAdvanced)
			return {
				...toRung(ctx, s, s.rank - 1),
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
	// The next rung by position: tempo rungs repeat their exercise.
	if (ctx.conservative || ctx.ladder[s.rank + 1]?.ex !== b.exerciseId) return s;
	const n = toRung(ctx, s, s.rank + 1);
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
		s = {
			...toRung(ctx, s, s.rank - 1),
			sets: ctx.startSets,
			reason: "REENTRY",
		};
	return s;
}

/** Calibration start rung (§6.3): inactive rung 1, "some" rung 2, active rung 3; 65+ lower body one easier. */
export function startRank(
	tier: "inactive" | "some" | "active",
	pattern: Pattern,
	older: boolean,
): number {
	const base = tier === "inactive" ? 0 : tier === "some" ? 1 : 2;
	const lower =
		pattern === "squat" || pattern === "lunge" || pattern === "hinge";
	return Math.max(0, base - (older && lower ? 1 : 0));
}
