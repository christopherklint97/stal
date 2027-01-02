// Session builder (research 05 §3.1, §6.2): full-body strength in three formats by the time she
// has (circuit up to 20 min, paired sets up to 30, full session beyond), every session with a
// 10-minute version (4 patterns × 2 rounds), and short mobility routines. Gym days are straight
// sets, one machine at a time.
import {
	BALANCE,
	BAR_KG,
	isLower,
	LADDERS,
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

/** "Legs and glutes first": three for the legs and hips, led by the glutes, then the rest. */
const LEGS_FIRST: Record<"A" | "B" | "C", Pattern[]> = {
	A: ["glute", "squat", "hinge"],
	B: ["glute", "lunge", "hinge"],
	C: ["glute", "squat", "hinge"],
};
const THEN: Pattern[] = ["pull", "push", "core"];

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
	/** Lighter sets before the first one (the first lift of a gym session). */
	warmup?: { kg: number; reps: number }[];
};

export type SessionFormat = "circuit" | "pairs" | "full" | "mobility";

export type SessionPlan = {
	format: SessionFormat;
	/** For the screen: her chosen minutes, or the estimate when the work is far from them. */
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

const estimate = (es: PlannedExercise[]) => Math.round(total(es) / 60);

/** The minutes to show: her own, or what the work really takes when that is far from it. */
const SHOW_ESTIMATE_MIN = 5;
function shownMinutes(es: PlannedExercise[], chosen: number): number {
	const est = estimate(es);
	return Math.abs(est - chosen) >= SHOW_ESTIMATE_MIN ? est : chosen;
}

export function planned(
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
 * sets the effort to easy; it never adds. Swaps she chose are already in `states`.
 * `glutes`: the "Legs and glutes first" session instead of the whole-body one.
 */
export function strengthSession(input: {
	label: "A" | "B" | "C";
	minutes: number;
	version: "full" | "short";
	states: ReadonlyMap<Pattern, PatternState>;
	easy: boolean;
	glutes?: boolean;
	/** The focus is chosen but rests (pain): nothing gets more sets than it had with it. */
	glutesRest?: boolean;
}): SessionPlan {
	if ([...input.states.values()].some((s) => s.level === "gym"))
		return gymSession(input);
	if (input.glutes) return legsFirstSession(input);
	const had = input.glutesRest ? legsFirstSession(input) : null;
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
		rounds = input.easy || input.minutes < 20 ? 2 : (had?.rounds ?? 3);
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
	if (had && format !== "circuit")
		for (const e of ex)
			e.sets = Math.min(
				e.sets,
				had.exercises.find((h) => h.slot === e.slot)?.sets ?? e.sets,
			);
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
		minutes:
			input.version === "short"
				? estimate(ex)
				: shownMinutes(ex, input.minutes),
		rounds,
		exercises: ex,
	};
}

/**
 * Every session: hip thrust or bridge, squat or lunge, deadlift, then one pull and one push, and
 * core if there is time. Two sets each for the first two from the start makes about ten hard
 * sets a week for the glutes over two sessions; more comes from progress. Short on time, sets go
 * from the upper body and core first, but the pull and the push always stay.
 */
function legsFirstSession(input: {
	label: "A" | "B" | "C";
	minutes: number;
	version: "full" | "short";
	states: ReadonlyMap<Pattern, PatternState>;
	easy: boolean;
}): SessionPlan {
	const has = (p: Pattern) => input.states.has(p);
	const st = (p: Pattern) => input.states.get(p) as PatternState;
	let legs = LEGS_FIRST[input.label].filter(has);
	// No way to train on the floor leaves no hip thrust: the other leg exercise takes its place.
	if (!has("glute")) legs = (["squat", "lunge", "hinge"] as const).filter(has);
	const upper = THEN.filter(has);
	// Legs and upper body take turns, so one rests while the other works.
	const mixed = legs
		.flatMap((p, i) => [p, upper[i]])
		.filter((p): p is Pattern => p != null);
	const cut = (n: number) => (input.easy ? Math.max(1, n - 1) : n);
	const setsOf = (p: Pattern) =>
		cut(
			Math.max(
				st(p).sets,
				legs.indexOf(p) === 0 || legs.indexOf(p) === 1 ? 2 : 1,
			),
		);

	if (input.version === "short") {
		const four = [legs[0], "pull", legs[1], "push"].filter(
			(p): p is Pattern => p != null && has(p as Pattern),
		);
		const exercises = four.map((p) => planned(st(p), 2, 15, input.easy));
		return {
			format: "circuit",
			minutes: estimate(exercises),
			rounds: 2,
			exercises,
		};
	}
	if (input.minutes <= 20) {
		// Two rounds of six; a third round only once she has worked up to it, without the core.
		const rounds = setsOf(legs[0] ?? "squat") >= 3 ? 3 : 2;
		const exercises = mixed
			.slice(0, rounds === 3 ? 5 : 6)
			.map((p) => planned(st(p), rounds, 20, input.easy));
		return {
			format: "circuit",
			minutes: shownMinutes(exercises, input.minutes),
			rounds,
			exercises,
		};
	}
	const pairs = input.minutes <= 30;
	let ex = (pairs ? mixed : [...legs, ...upper]).map((p, i) => ({
		...planned(
			st(p),
			pairs ? Math.min(setsOf(p), 2) : setsOf(p),
			pairs ? (i % 2 === 0 ? 15 : 60) : st(p).loadKg != null ? 90 : 60,
			input.easy,
		),
		supersetGroup: pairs ? String.fromCharCode(97 + Math.floor(i / 2)) : null,
	}));
	const budget = input.minutes * 60;
	const patternOf = (e: PlannedExercise) => e.slot.split("@")[0] as Pattern;
	// Who gives up a set first: core, push and pull, then the deadlift, the squat, the glutes.
	const giveWay = [...legs, ...upper].reverse();
	while (total(ex) > budget) {
		const from = (ps: Pattern[]) =>
			ex
				.filter((e) => ps.includes(patternOf(e)) && e.sets > 1)
				.sort(
					(a, b) =>
						b.sets - a.sets ||
						giveWay.indexOf(patternOf(a)) - giveWay.indexOf(patternOf(b)),
				)[0];
		const less = from(upper) ?? from(legs);
		if (!less) break;
		less.sets -= 1;
	}
	if (total(ex) > budget) ex = ex.filter((e) => patternOf(e) !== "core");
	return {
		format: pairs ? "pairs" : "full",
		minutes: shownMinutes(ex, input.minutes),
		rounds: 1,
		exercises: ex,
	};
}

/** Walking to the next machine, setting it and loading it; a barbell and its rack take longer. */
const GYM_CHANGE_S = 45;
const GYM_BARBELL_S = 45;
const BARBELLS = new Set(
	Object.values(LADDERS).flatMap((l) =>
		(l.gym ?? []).filter((r) => r.barbell).map((r) => r.ex),
	),
);
const GYM_REST = { lift: 90, small: 60, warmup: 45 };
const LIFTS: readonly Pattern[] = ["glute", "squat", "lunge", "hinge"];

const gymTotal = (es: PlannedExercise[]) =>
	total(es) +
	es.reduce(
		(n, e) =>
			n +
			GYM_CHANGE_S +
			(BARBELLS.has(e.exerciseId) ? GYM_BARBELL_S : 0) +
			(e.warmup ?? []).reduce((m, w) => m + w.reps * 3 + GYM_REST.warmup, 0),
		0,
	);

/** One or two lighter sets up to the first weight; a bare bar is preceded by no weight at all. */
function gymWarmup(s: PatternState): { kg: number; reps: number }[] {
	const kg = s.loadKg;
	if (kg == null) return [];
	const step = s.rung.step ?? 5;
	const at = (part: number) => {
		const w = Math.floor((kg * part) / step) * step;
		return s.rung.bar && w < BAR_KG ? (kg > BAR_KG ? BAR_KG : 0) : w;
	};
	const first = { kg: at(0.5), reps: 10 };
	const second = { kg: at(0.75), reps: 5 };
	return kg >= 40 && second.kg > first.kg ? [first, second] : [first];
}

/**
 * A gym day: straight sets on one exercise after another, the heavy legs and hips while she is
 * fresh, then one pull and one push, then the small things if the minutes allow. Two sets each;
 * the first lift gets a third once she has worked up to it, and the small machines one until then.
 * Two versions take turns (label A and B): leg press or step-ups, row or pulldown, and so on.
 */
function gymSession(input: {
	label: "A" | "B" | "C";
	minutes: number;
	version: "full" | "short";
	states: ReadonlyMap<Pattern, PatternState>;
	easy: boolean;
	glutes?: boolean;
	glutesRest?: boolean;
}): SessionPlan {
	const { minutes, easy } = input;
	const short = input.version === "short";
	const has = (p: Pattern) => input.states.has(p);
	const st = (p: Pattern) => input.states.get(p) as PatternState;
	const leg = input.label === "B" ? "lunge" : "squat";
	const legs: Pattern[] = (
		input.glutes ? LEGS_FIRST[input.label] : ([leg, "hinge"] as Pattern[])
	).filter(has);
	const upper = (["pull", "push"] as Pattern[]).filter(has);
	const small: Pattern[] = input.glutes
		? ["abduct", "legcurl", "core"]
		: ["core", "carry"];
	const most = short
		? 3
		: minutes <= 20
			? 4
			: minutes <= 30
				? input.glutes
					? 6
					: 5
				: minutes <= 40
					? 6
					: 8;
	// Short on time the deadlift waits for the longer session before the pull or the push does.
	const order = [
		...legs.slice(0, Math.max(1, most - upper.length)),
		...upper,
		...small.filter(has),
	].slice(0, most);
	let ex = order.map((p, i): PlannedExercise => {
		const s = st(p);
		const third = i === 0 && s.workedUp && !short && !input.glutesRest;
		const sets = third
			? 3
			: i < 2
				? 2
				: small.includes(p) && !s.workedUp
					? 1
					: Math.min(s.sets, 2);
		const e = planned(
			s,
			short && i > 0 ? 1 : easy ? Math.max(1, sets - 1) : sets,
			LIFTS.includes(p) ? GYM_REST.lift : GYM_REST.small,
			easy,
		);
		return i === 0 ? { ...e, warmup: gymWarmup(s) } : e;
	});
	// A couple of minutes over is no reason to leave something out.
	const budget = (minutes + 2) * 60;
	while (!short && gymTotal(ex) > budget) {
		// The small things go first, then a set at a time from the end, never an exercise.
		if (ex.length > legs.length + upper.length && ex.length > 4) {
			ex = ex.slice(0, -1);
			continue;
		}
		const less = ex.findLast((e) => e.sets > 1);
		if (!less) break;
		less.sets -= 1;
	}
	const est = Math.round(gymTotal(ex) / 60);
	return {
		format: "full",
		minutes:
			short || Math.abs(est - minutes) >= SHOW_ESTIMATE_MIN ? est : minutes,
		rounds: 1,
		exercises: ex,
	};
}

/** A gym session that leads with the legs and hips (pain can take them out of it). */
export const legsLead = (plan: SessionPlan): boolean => {
	const [pattern, level] = (plan.exercises[0]?.slot ?? "").split("@");
	return level === "gym" && isLower(pattern as Pattern);
};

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
