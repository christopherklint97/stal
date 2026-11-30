// Running drafts (move a run, change the goal, change a run's type) pass the same hard limits as
// the plan itself: the single-run cap (caps.ts), the pain gate (pain-gate.ts), the unlocks for
// strides and quality work (plan.ts) and the scheduling rules (schedule.ts). Pure: the server
// builds the context, this module answers, with the same Validation shape as lifting drafts.
import { type Cap, type CapRun, capFor } from "./caps.ts";
import { isoOf } from "./days.ts";
import {
	GOAL_ORDER,
	GOALS,
	type Goal,
	harder,
	type PlannedRun,
	type RunType,
	type Timeline,
} from "./plan.ts";
import { type CalRun, collisions, type LiftDay } from "./schedule.ts";

export type RunDraftPayload =
	| { kind: "move_run"; key: string; toDate: string }
	| { kind: "run_goal"; goal: Goal; raceDate?: string | null }
	| { kind: "run_type"; key: string; type: RunType; minutes?: number };

export type RunDraftKind = RunDraftPayload["kind"];
export const RUN_DRAFT_KINDS: readonly RunDraftKind[] = [
	"move_run",
	"run_goal",
	"run_type",
];

export type RunCtx = {
	goal: Goal;
	raceDay: number | null;
	week: number;
	today: number;
	/** This week's runs, placed by the scheduler. */
	runs: readonly PlannedRun[];
	lifts: readonly LiftDay[];
	consecutiveOk: boolean;
	unlocked: { strides: boolean; quality: boolean };
	/** The plan's current pain state: red = no running, amber = hold and cut. */
	gate: "green" | "amber" | "red";
	/** Every logged run, for the 30-day cap. */
	history: readonly CapRun[];
	pace: number | null;
	/** Minutes the engine plans for a run of this type this week (before the cap). */
	plannedMinutes: (type: RunType) => number;
	timeline: (goal: Goal, raceDay: number | null) => Timeline;
	dayOf: (iso: string) => number;
};

type V = { code: string; message: string };
export type RunValidation = {
	ok: boolean;
	violations: V[];
	warnings: string[];
	changes: {
		exerciseId: null;
		field: string;
		before: string | number | null;
		after: string | number | null;
		sessions: number;
	}[];
};

const LABEL: Record<RunType, string> = {
	walk_run: "walk-run",
	easy: "easy run",
	strides: "easy run with strides",
	quality: "quality run",
	long: "long run",
};
export const runLabel = (t: RunType) => LABEL[t];

/** The most a run may be on `day`, in minutes (time cap, and the distance cap via pace). */
export function capMinutes(cap: Cap, pace: number | null): number {
	return pace != null && Number.isFinite(cap.maxKm)
		? Math.min(cap.maxMinutes, cap.maxKm * pace)
		: cap.maxMinutes;
}

export function validateRunDraft(
	payload: RunDraftPayload,
	ctx: RunCtx | null,
): RunValidation {
	const violations: V[] = [];
	const warnings: string[] = [];
	const changes: RunValidation["changes"] = [];
	const done = (): RunValidation => ({
		ok: violations.length === 0,
		violations,
		warnings,
		changes,
	});
	const v = (code: string, message: string) =>
		violations.push({ code, message });
	if (!ctx) {
		v("no_run_plan", "There is no run plan yet. Set a running goal first.");
		return done();
	}
	const change = (
		field: string,
		before: string | number | null,
		after: string | number | null,
	) => changes.push({ exerciseId: null, field, before, after, sessions: 1 });

	if (payload.kind === "run_goal") {
		if (!GOAL_ORDER.includes(payload.goal)) {
			v("goal", "Unknown goal.");
			return done();
		}
		const raceDay =
			payload.raceDate == null ? null : ctx.dayOf(payload.raceDate);
		if (raceDay != null && !Number.isFinite(raceDay))
			v("race_date", "Race date must be YYYY-MM-DD.");
		if (raceDay != null && raceDay <= ctx.today)
			v("race_past", "The race date must be in the future.");
		if (payload.goal === ctx.goal && raceDay === ctx.raceDay)
			v("no_change", "That's already the goal.");
		const up = GOAL_ORDER.indexOf(payload.goal) > GOAL_ORDER.indexOf(ctx.goal);
		if (up && ctx.gate !== "green")
			v(
				"pain_gate",
				"A pain check isn't green right now. The goal can't go up until runs feel settled again.",
			);
		const t = ctx.timeline(payload.goal, raceDay);
		if (raceDay != null && t.raceOk === false)
			v(
				"race_too_soon",
				`A ${payload.goal} race on ${isoOf(raceDay)} is earlier than the plan can safely get there (earliest ${isoOf(t.raceEarliestDay)}). Pick a later race.`,
			);
		warnings.push(
			`Realistic timeline: ${t.researchWeeks[0]}–${t.researchWeeks[1]} weeks from the start; earliest from here about ${isoOf(t.earliestDay)}.`,
		);
		if (GOALS[payload.goal].runDays !== GOALS[ctx.goal].runDays)
			warnings.push(
				`${GOALS[payload.goal].runDays} runs a week instead of ${GOALS[ctx.goal].runDays}.`,
			);
		change("goal", ctx.goal, payload.goal);
		if (raceDay !== ctx.raceDay)
			change(
				"race",
				ctx.raceDay == null ? null : isoOf(ctx.raceDay),
				raceDay == null ? null : isoOf(raceDay),
			);
		return done();
	}

	const run = ctx.runs.find((r) => r.key === payload.key);
	if (!run) {
		v("unknown_run", "That run isn't in this week's plan.");
		return done();
	}
	if (run.status === "done") {
		v("run_done", "That run is already done.");
		return done();
	}
	if (run.status === "blocked" || ctx.gate === "red") {
		v(
			"pain_red",
			"Running is paused after a red pain check or an active pain flag. Nothing can be moved or changed until it clears.",
		);
		return done();
	}

	if (payload.kind === "move_run") {
		const to = ctx.dayOf(payload.toDate);
		if (!Number.isFinite(to)) {
			v("date", "Date must be YYYY-MM-DD.");
			return done();
		}
		if (to < ctx.today) v("past", "Runs can't be moved into the past.");
		if (to < ctx.week || to >= ctx.week + 7)
			v(
				"other_week",
				"Runs move within this week only. A missed run is skipped, never carried over.",
			);
		if (to === run.day) v("no_change", "The run is already on that day.");
		const moved: CalRun[] = ctx.runs.map((r) => ({
			key: r.key,
			type: r.type,
			minutes: r.minutes,
			day: r.key === run.key ? to : r.day,
			done: r.status === "done",
			blocked: r.status === "blocked",
		}));
		const before = collisions({
			week: ctx.week,
			lifts: ctx.lifts,
			runs: ctx.runs.map((r) => ({
				key: r.key,
				type: r.type,
				minutes: r.minutes,
				day: r.day,
				done: r.status === "done",
				blocked: r.status === "blocked",
			})),
			consecutiveOk: ctx.consecutiveOk,
		});
		const had = new Set(before.map((c) => `${c.code}:${c.day}`));
		for (const c of collisions({
			week: ctx.week,
			lifts: ctx.lifts,
			runs: moved,
			consecutiveOk: ctx.consecutiveOk,
		})) {
			if (had.has(`${c.code}:${c.day}`)) continue;
			if (c.severity === "hard") v(c.code, c.text);
			else warnings.push(c.text);
		}
		// The cap is per day: moving a run can change its 30-day reference.
		const limit = capMinutes(capFor(ctx.history, to), ctx.pace);
		if (run.minutes > limit)
			warnings.push(
				`On that day the run is capped at ${Math.floor(limit)} min (+8 % over your longest run in 30 days); it will be shortened.`,
			);
		change("day", run.day == null ? null : isoOf(run.day), isoOf(to));
		return done();
	}

	// run_type
	const type = payload.type;
	if (!(type in LABEL)) {
		v("type", "Unknown run type.");
		return done();
	}
	if (type === run.type && payload.minutes == null)
		v("no_change", `It's already a ${LABEL[type]}.`);
	const up = harder(run.type, type);
	if (up && ctx.gate !== "green")
		v(
			"pain_amber",
			"After an amber pain check runs stay easy and shorter. No harder runs until checks are green again.",
		);
	if (type === "strides" && !ctx.unlocked.strides)
		v(
			"locked_strides",
			"Strides start after 8 weeks of continuous running with green pain checks.",
		);
	if (type === "quality" && !ctx.unlocked.quality)
		v(
			"locked_quality",
			"Quality runs start after 12 weeks of continuous running, from the 10K goal up, with green pain checks.",
		);
	if (run.type === "walk_run" && type !== "walk_run")
		v(
			"ladder",
			"The walk-run ladder moves up only after two green sessions at each step; a run can't skip it.",
		);
	if (
		type === "long" &&
		ctx.runs.some((r) => r.key !== run.key && r.type === "long")
	)
		v("two_long", "There's already a long run this week.");
	if (type === "quality") {
		const hard = ctx.runs.filter(
			(r) => r.key !== run.key && r.type === "quality",
		).length;
		const allowed =
			(ctx.goal === "half" || ctx.goal === "marathon") && ctx.unlocked.quality
				? 2
				: 1;
		if (hard >= allowed)
			v("hard_share", "That would be too many hard runs this week (80/20).");
	}
	const planned = ctx.plannedMinutes(type);
	const minutes = payload.minutes ?? Math.min(planned, run.minutes);
	if (payload.minutes != null) {
		if (!Number.isFinite(minutes) || minutes < 10)
			v("minutes_range", "A run is at least 10 minutes.");
		if (minutes > planned)
			v(
				"over_plan",
				`${minutes} min is longer than the plan has for a ${LABEL[type]} this week (${Math.round(planned)} min).`,
			);
	}
	const onDay = run.day ?? Math.max(ctx.today, ctx.week);
	const cap = capFor(ctx.history, onDay);
	const limit = capMinutes(cap, ctx.pace);
	if (minutes > limit)
		v(
			"spike_cap",
			cap.allowance
				? `No run in the last 30 days: the first session is at most ${cap.maxMinutes} min.`
				: `${minutes} min is over the single-run cap (${Math.floor(limit)} min, +8 % over your longest run in 30 days).`,
		);
	if (run.day != null) {
		const moved = ctx.runs.map((r) => ({
			key: r.key,
			type: r.key === run.key ? type : r.type,
			minutes: r.minutes,
			day: r.day,
			done: r.status === "done",
			blocked: r.status === "blocked",
		}));
		for (const c of collisions({
			week: ctx.week,
			lifts: ctx.lifts,
			runs: moved,
			consecutiveOk: ctx.consecutiveOk,
		}))
			if (c.runKey === run.key && c.severity === "hard") v(c.code, c.text);
	}
	change("type", LABEL[run.type], LABEL[type]);
	if (payload.minutes != null) change("minutes", run.minutes, minutes);
	return done();
}
