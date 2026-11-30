// Running drafts (move a run, change the goal, change a run's type) pass the same hard limits as
// the plan itself: the single-run cap (caps.ts), the pain gate (pain-gate.ts), the unlocks for
// strides and quality work (plan.ts) and the scheduling rules (schedule.ts). Pure: the server
// builds the context, this module answers, with the same Validation shape as lifting drafts.
import { tr } from "../text.ts";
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
const LABEL_SV: Record<RunType, string> = {
	walk_run: "gå-spring",
	easy: "lugn löpning",
	strides: "lugn löpning med stegringar",
	quality: "kvalitetspass",
	long: "långpass",
};
export const runLabel = (t: RunType) => tr({ en: LABEL[t], sv: LABEL_SV[t] });

// "Ett {race} den …": the goal as a race.
const RACE_SV: Record<Goal, string> = {
	run30: "30-minuterslopp",
	"5k": "5 km-lopp",
	"10k": "10 km-lopp",
	half: "halvmaraton",
	marathon: "maraton",
};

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
		v(
			"no_run_plan",
			tr({
				en: "There is no run plan yet. Set a running goal first.",
				sv: "Det finns ingen löpplan än. Sätt ett löpmål först.",
			}),
		);
		return done();
	}
	const change = (
		field: string,
		before: string | number | null,
		after: string | number | null,
	) => changes.push({ exerciseId: null, field, before, after, sessions: 1 });

	if (payload.kind === "run_goal") {
		if (!GOAL_ORDER.includes(payload.goal)) {
			v("goal", tr({ en: "Unknown goal.", sv: "Okänt mål." }));
			return done();
		}
		const raceDay =
			payload.raceDate == null ? null : ctx.dayOf(payload.raceDate);
		if (raceDay != null && !Number.isFinite(raceDay))
			v(
				"race_date",
				tr({
					en: "Race date must be YYYY-MM-DD.",
					sv: "Loppdatumet ska vara ÅÅÅÅ-MM-DD.",
				}),
			);
		if (raceDay != null && raceDay <= ctx.today)
			v(
				"race_past",
				tr({
					en: "The race date must be in the future.",
					sv: "Loppdatumet måste ligga i framtiden.",
				}),
			);
		if (payload.goal === ctx.goal && raceDay === ctx.raceDay)
			v(
				"no_change",
				tr({ en: "That's already the goal.", sv: "Det är redan målet." }),
			);
		const up = GOAL_ORDER.indexOf(payload.goal) > GOAL_ORDER.indexOf(ctx.goal);
		if (up && ctx.gate !== "green")
			v(
				"pain_gate",
				tr({
					en: "A pain check isn't green right now. The goal can't go up until runs feel settled again.",
					sv: "En smärtkontroll är inte grön just nu. Målet kan inte höjas förrän löpningen känns stabil igen.",
				}),
			);
		const t = ctx.timeline(payload.goal, raceDay);
		if (raceDay != null && t.raceOk === false)
			v(
				"race_too_soon",
				tr({
					en: `A ${payload.goal} race on ${isoOf(raceDay)} is earlier than the plan can safely get there (earliest ${isoOf(t.raceEarliestDay)}). Pick a later race.`,
					sv: `Ett ${RACE_SV[payload.goal]} ${isoOf(raceDay)} är tidigare än planen säkert hinner fram (tidigast ${isoOf(t.raceEarliestDay)}). Välj ett senare lopp.`,
				}),
			);
		warnings.push(
			tr({
				en: `Realistic timeline: ${t.researchWeeks[0]}–${t.researchWeeks[1]} weeks from the start; earliest from here about ${isoOf(t.earliestDay)}.`,
				sv: `Realistisk tidslinje: ${t.researchWeeks[0]}–${t.researchWeeks[1]} veckor från start; tidigast härifrån runt ${isoOf(t.earliestDay)}.`,
			}),
		);
		if (GOALS[payload.goal].runDays !== GOALS[ctx.goal].runDays)
			warnings.push(
				tr({
					en: `${GOALS[payload.goal].runDays} runs a week instead of ${GOALS[ctx.goal].runDays}.`,
					sv: `${GOALS[payload.goal].runDays} löppass i veckan i stället för ${GOALS[ctx.goal].runDays}.`,
				}),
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
		v(
			"unknown_run",
			tr({
				en: "That run isn't in this week's plan.",
				sv: "Det löppasset finns inte i veckans plan.",
			}),
		);
		return done();
	}
	if (run.status === "done") {
		v(
			"run_done",
			tr({
				en: "That run is already done.",
				sv: "Det löppasset är redan gjort.",
			}),
		);
		return done();
	}
	if (run.status === "blocked" || ctx.gate === "red") {
		v(
			"pain_red",
			tr({
				en: "Running is paused after a red pain check or an active pain flag. Nothing can be moved or changed until it clears.",
				sv: "Löpningen är pausad efter en röd smärtkontroll eller en aktiv smärtflagga. Inget kan flyttas eller ändras förrän det har släppt.",
			}),
		);
		return done();
	}

	if (payload.kind === "move_run") {
		const to = ctx.dayOf(payload.toDate);
		if (!Number.isFinite(to)) {
			v(
				"date",
				tr({
					en: "Date must be YYYY-MM-DD.",
					sv: "Datumet ska vara ÅÅÅÅ-MM-DD.",
				}),
			);
			return done();
		}
		if (to < ctx.today)
			v(
				"past",
				tr({
					en: "Runs can't be moved into the past.",
					sv: "Löppass kan inte flyttas bakåt i tiden.",
				}),
			);
		if (to < ctx.week || to >= ctx.week + 7)
			v(
				"other_week",
				tr({
					en: "Runs move within this week only. A missed run is skipped, never carried over.",
					sv: "Löppass flyttas bara inom den här veckan. Ett missat pass hoppas över, det skjuts aldrig fram.",
				}),
			);
		if (to === run.day)
			v(
				"no_change",
				tr({
					en: "The run is already on that day.",
					sv: "Löppasset ligger redan den dagen.",
				}),
			);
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
				tr({
					en: `On that day the run is capped at ${Math.floor(limit)} min (+8 % over your longest run in 30 days); it will be shortened.`,
					sv: `Den dagen får passet vara högst ${Math.floor(limit)} min (+8 % över din längsta runda på 30 dagar); det kortas.`,
				}),
			);
		change("day", run.day == null ? null : isoOf(run.day), isoOf(to));
		return done();
	}

	// run_type
	const type = payload.type;
	if (!(type in LABEL)) {
		v("type", tr({ en: "Unknown run type.", sv: "Okänd löptyp." }));
		return done();
	}
	if (type === run.type && payload.minutes == null)
		v(
			"no_change",
			tr({
				en: `It's already a ${LABEL[type]}.`,
				sv: `Det är redan ${LABEL_SV[type]}.`,
			}),
		);
	const up = harder(run.type, type);
	if (up && ctx.gate !== "green")
		v(
			"pain_amber",
			tr({
				en: "After an amber pain check runs stay easy and shorter. No harder runs until checks are green again.",
				sv: "Efter en gul smärtkontroll blir löpningen lugnare och kortare. Inga hårdare pass förrän kontrollerna är gröna igen.",
			}),
		);
	if (type === "strides" && !ctx.unlocked.strides)
		v(
			"locked_strides",
			tr({
				en: "Strides start after 8 weeks of continuous running with green pain checks.",
				sv: "Stegringar börjar efter 8 veckor av sammanhängande löpning med gröna smärtkontroller.",
			}),
		);
	if (type === "quality" && !ctx.unlocked.quality)
		v(
			"locked_quality",
			tr({
				en: "Quality runs start after 12 weeks of continuous running, from the 10K goal up, with green pain checks.",
				sv: "Kvalitetspass börjar efter 12 veckor av sammanhängande löpning, från 10 km-målet och uppåt, med gröna smärtkontroller.",
			}),
		);
	if (run.type === "walk_run" && type !== "walk_run")
		v(
			"ladder",
			tr({
				en: "The walk-run ladder moves up only after two green sessions at each step; a run can't skip it.",
				sv: "Gå-spring-stegen går bara uppåt efter två gröna pass på varje steg; ett pass kan inte hoppa över den.",
			}),
		);
	if (
		type === "long" &&
		ctx.runs.some((r) => r.key !== run.key && r.type === "long")
	)
		v(
			"two_long",
			tr({
				en: "There's already a long run this week.",
				sv: "Det finns redan ett långpass den här veckan.",
			}),
		);
	if (type === "quality") {
		const hard = ctx.runs.filter(
			(r) => r.key !== run.key && r.type === "quality",
		).length;
		const allowed =
			(ctx.goal === "half" || ctx.goal === "marathon") && ctx.unlocked.quality
				? 2
				: 1;
		if (hard >= allowed)
			v(
				"hard_share",
				tr({
					en: "That would be too many hard runs this week (80/20).",
					sv: "Det blir för många hårda pass den här veckan (80/20).",
				}),
			);
	}
	const planned = ctx.plannedMinutes(type);
	const minutes = payload.minutes ?? Math.min(planned, run.minutes);
	if (payload.minutes != null) {
		if (!Number.isFinite(minutes) || minutes < 10)
			v(
				"minutes_range",
				tr({
					en: "A run is at least 10 minutes.",
					sv: "Ett löppass är minst 10 minuter.",
				}),
			);
		if (minutes > planned)
			v(
				"over_plan",
				tr({
					en: `${minutes} min is longer than the plan has for a ${LABEL[type]} this week (${Math.round(planned)} min).`,
					sv: `${minutes} min är längre än planen har för ${LABEL_SV[type]} den här veckan (${Math.round(planned)} min).`,
				}),
			);
	}
	const onDay = run.day ?? Math.max(ctx.today, ctx.week);
	const cap = capFor(ctx.history, onDay);
	const limit = capMinutes(cap, ctx.pace);
	if (minutes > limit)
		v(
			"spike_cap",
			cap.allowance
				? tr({
						en: `No run in the last 30 days: the first session is at most ${cap.maxMinutes} min.`,
						sv: `Ingen löpning de senaste 30 dagarna: första passet är högst ${cap.maxMinutes} min.`,
					})
				: tr({
						en: `${minutes} min is over the single-run cap (${Math.floor(limit)} min, +8 % over your longest run in 30 days).`,
						sv: `${minutes} min är över taket för ett enskilt pass (${Math.floor(limit)} min, +8 % över din längsta runda på 30 dagar).`,
					}),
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
	change("type", runLabel(run.type), runLabel(type));
	if (payload.minutes != null) change("minutes", run.minutes, minutes);
	return done();
}
