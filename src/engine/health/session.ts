// Session builder (research 05 §3.1, §6.2): full-body strength in three formats by the time she
// has (circuit up to 20 min, paired sets up to 30, full session beyond), every session with a
// 10-minute version (4 patterns × 2 rounds), and short mobility routines.
import {
	BALANCE,
	type LadderFilter,
	MOBILITY,
	type Pattern,
	rungAllowed,
} from "./ladders.ts";
import { EFFORT_TO_RIR, HEALTH } from "./profile.ts";
import type { PatternState, Reason } from "./progression.ts";

export const ORDERS: Record<"A" | "B" | "C", Pattern[]> = {
	A: ["squat", "push", "hinge", "pull", "core", "carry"],
	B: ["lunge", "pull", "hinge", "push", "core", "carry"],
	C: ["squat", "pull", "lunge", "push", "core"],
};

export type PlannedExercise = {
	exerciseId: string;
	/** `pattern@level` for strength, "mobility" or "balance". */
	slot: string;
	sets: number;
	repMin: number;
	repMax: number;
	/** Ghost reps, or seconds when `timed`. */
	target: number;
	timed: boolean;
	uni: boolean;
	tempo: "3-1-1" | "pause" | null;
	band: string | null;
	loadKg: number | null;
	targetRir: number;
	restS: number;
	supersetGroup: string | null;
	reason: Reason | null;
};

export type SessionFormat = "circuit" | "pairs" | "full" | "mobility";

export type SessionPlan = {
	format: SessionFormat;
	minutes: number;
	/** Circuits: go round the list this many times. */
	rounds: number;
	exercises: PlannedExercise[];
};

const WARMUP_S = 180;

function seconds(e: PlannedExercise): number {
	const work = e.timed ? e.target : e.target * 3;
	return e.sets * (work * (e.uni ? 2 : 1) + e.restS);
}

const total = (es: PlannedExercise[]) =>
	WARMUP_S + es.reduce((n, e) => n + seconds(e), 0);

function planned(
	s: PatternState,
	sets: number,
	restS: number,
	easy: boolean,
): PlannedExercise {
	const timed = Boolean(s.rung.iso || s.rung.carry);
	return {
		exerciseId: s.rung.ex,
		slot: `${s.pattern}@${s.level}`,
		sets,
		repMin: timed ? 0 : s.repMin,
		repMax: timed ? 0 : s.repMax,
		target: s.target,
		timed,
		uni: Boolean(s.rung.uni),
		tempo: s.tempo,
		band: s.band,
		loadKg: s.loadKg,
		targetRir: easy ? EFFORT_TO_RIR.easy : EFFORT_TO_RIR.good,
		restS,
		supersetGroup: null,
		reason: s.reason,
	};
}

/**
 * `strength_session` + `fit_to_time`: full body every time; drops sets before exercises and
 * carry or core before the main patterns. `easy` (a low day or light mode) takes a set off and
 * sets the effort to easy; it never adds.
 */
export function strengthSession(input: {
	label: "A" | "B" | "C";
	minutes: number;
	version: "full" | "short";
	states: ReadonlyMap<Pattern, PatternState>;
	easy: boolean;
	/** Exercise swaps she chose, by slot (`pattern@level`). */
	overrides?: Readonly<Record<string, string>>;
}): SessionPlan {
	const order = ORDERS[input.label].filter((p) => input.states.has(p));
	const st = (p: Pattern) => input.states.get(p) as PatternState;
	const cut = (n: number) => (input.easy ? Math.max(1, n - 1) : n);
	let format: SessionFormat;
	let rounds = 1;
	let ex: PlannedExercise[];
	if (input.version === "short") {
		format = "circuit";
		rounds = 2;
		ex = order
			.filter((p) => p !== "carry")
			.slice(0, 4)
			.map((p) => planned(st(p), 2, 15, input.easy));
	} else if (input.minutes <= 20) {
		format = "circuit";
		rounds = input.easy ? 2 : input.minutes >= 20 ? 3 : 2;
		ex = order
			.filter((p) => p !== "carry")
			.slice(0, 5)
			.map((p) => planned(st(p), rounds, 20, input.easy));
	} else if (input.minutes <= 30) {
		format = "pairs";
		ex = order.map((p, i) => ({
			...planned(
				st(p),
				cut(Math.min(st(p).sets, 2)),
				i % 2 === 0 ? 15 : 60,
				input.easy,
			),
			supersetGroup: String.fromCharCode(97 + Math.floor(i / 2)),
		}));
	} else {
		format = "full";
		ex = order.map((p) =>
			planned(
				st(p),
				cut(st(p).sets),
				st(p).loadKg != null ? 90 : 60,
				input.easy,
			),
		);
	}
	for (const e of ex) {
		const o = input.overrides?.[e.slot];
		if (o) e.exerciseId = o;
	}
	const budget = (input.version === "short" ? 10 : input.minutes) * 60;
	if (format !== "circuit") {
		// Drop sets first, then the carry and core, never below the four main patterns.
		while (total(ex) > budget && ex.some((e) => e.sets > 1)) {
			const most = ex.reduce((a, b) => (b.sets > a.sets ? b : a));
			most.sets -= 1;
		}
		for (const p of ["carry", "core"])
			if (total(ex) > budget && ex.length > 4)
				ex = ex.filter((e) => !e.slot.startsWith(`${p}@`));
	}
	return {
		format,
		minutes: input.version === "short" ? 10 : input.minutes,
		rounds,
		exercises: ex,
	};
}

/** A 5–10 minute mobility routine (two alternate); balance work is added at 65+. */
export function mobilitySession(input: {
	n: number;
	filter: LadderFilter;
	balance: boolean;
}): SessionPlan {
	const list = (MOBILITY[(input.n - 1) % MOBILITY.length] ?? []).filter((r) =>
		rungAllowed(r, input.filter),
	);
	const hold = (ex: string, slot: string, s: number): PlannedExercise => ({
		exerciseId: ex,
		slot,
		sets: 1,
		repMin: 0,
		repMax: 0,
		target: s,
		timed: true,
		uni: false,
		tempo: null,
		band: null,
		loadKg: null,
		targetRir: EFFORT_TO_RIR.easy,
		restS: 10,
		supersetGroup: null,
		reason: null,
	});
	const exercises = list.map((r) => hold(r.ex, "mobility", 40));
	if (input.balance)
		for (const r of BALANCE) exercises.push(hold(r.ex, "balance", 30));
	return {
		format: "mobility",
		minutes: HEALTH.mobilityMin,
		rounds: 1,
		exercises,
	};
}
