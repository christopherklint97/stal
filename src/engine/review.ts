// Weekly review facts: what improved, what stalled, next week's focus. Every number here comes
// from the engine (trends, projections, volume, deload check); the coach model only rephrases
// them (03 §2: "the LLM explains, the engine computes"). Without a model these lines are the
// review. Active pain flags shape the focus: nothing suggests more work for a flagged area
// (02 §7), and the flag itself is the first focus line.
import type { Group, Phase } from "./comeback.ts";
import { type DeloadCheck, SIGNAL_TEXT } from "./fatigue.ts";
import { type Region, regionCoversGroup } from "./red-flags.ts";

export type ReviewLift = {
	exerciseId: string;
	name: string;
	/** Smoothed e1RM now, kg. */
	current: number | null;
	/** Change of smoothed e1RM over the review week, kg (null without two points). */
	weekChange: number | null;
	slopePctWk: number;
	/** Engine projection 4 weeks out if the trend holds (capped, trend.ts). */
	projected4w: number | null;
	plateau: boolean;
};

export type ReviewInput = {
	/** Monday of the reviewed week, YYYY-MM-DD. */
	weekStart: string;
	sessionsDone: number;
	sessionsPlanned: number;
	setsDone: number;
	setsPlanned: number;
	volume: { group: Group; done: number; target: number }[];
	lifts: ReviewLift[];
	prs: { name: string; kind: string; value: number }[];
	deload: DeloadCheck | null;
	nextWeek: { week: number; phase: Phase } | null;
	readinessAvg: number | null;
	/** Active pain flags (red: a week, amber: a few days). */
	painFlags: { region: Region; level: "red" | "amber" }[];
	/** Running in the reviewed week and the plan's state now; null without runs or a plan. */
	running?: ReviewRunning | null;
};

export type ReviewRunning = {
	/** Where the plan stands, e.g. "walk-run step 3 of 9" (null without a plan). */
	level: string | null;
	runsDone: number;
	/** Planned runs, when the reviewed week is the plan's current week. */
	runsPlanned: number | null;
	minutes: number;
	km: number;
	gates: { green: number; amber: number; red: number; unchecked: number };
	gate: "green" | "amber" | "red" | null;
	restUntil: string | null;
	physio: boolean;
};

export type ReviewFacts = ReviewInput & {
	improved: string[];
	stalled: string[];
	focus: string[];
};

/** "Estimated 1RM …" → "estimated 1RM …" (keeps acronyms). */
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const kg = (n: number) => `${Math.round(n * 10) / 10} kg`;

/**
 * `covers(exerciseId, region)`: does a flag on `region` cover this lift (red-flags.ts
 * regionCovers)? Without it, any flag holds back every lift's plateau fix.
 */
export function reviewFacts(
	input: ReviewInput,
	covers: (exerciseId: string, region: Region) => boolean = () => true,
): ReviewFacts {
	const improved: string[] = [];
	const stalled: string[] = [];
	const focus: string[] = [];

	for (const l of input.lifts) {
		if (l.current == null) continue;
		if (l.plateau)
			stalled.push(
				`${l.name}: e1RM flat around ${kg(l.current)} for 4+ weeks.`,
			);
		else if (l.weekChange != null && l.weekChange > 0.05)
			improved.push(
				`${l.name}: e1RM up ${kg(l.weekChange)} to ${kg(l.current)}${l.projected4w != null ? `, on track for about ${kg(l.projected4w)} in 4 weeks` : ""}.`,
			);
		else if (l.weekChange != null && l.weekChange < -0.05)
			stalled.push(
				`${l.name}: e1RM down ${kg(-l.weekChange)} to ${kg(l.current)}.`,
			);
	}
	for (const pr of input.prs.slice(0, 3))
		improved.push(
			`New ${pr.kind} record on ${pr.name}: ${pr.kind === "reps" ? pr.value : kg(pr.value)}.`,
		);

	if (input.sessionsPlanned > 0) {
		const line = `${input.sessionsDone} of ${input.sessionsPlanned} planned sessions done.`;
		(input.sessionsDone >= input.sessionsPlanned ? improved : stalled).push(
			line,
		);
	}

	const under = input.volume.filter(
		(v) => v.target > 0 && v.done < v.target * 0.7,
	);
	if (under.length)
		stalled.push(
			`Under target volume: ${under.map((v) => `${v.group} ${Math.round(v.done)}/${v.target}`).join(", ")}.`,
		);

	const flags = input.painFlags;
	const flaggedGroup = (g: Group) =>
		flags.some((f) => regionCoversGroup(f.region, g));
	const flaggedLift = (id: string) => flags.some((f) => covers(id, f.region));
	if (flags.length)
		focus.push(
			`Pain flag on your ${[...new Set(flags.map((f) => f.region.replace("_", " ")))].join(", ")}: no added work there until it's cleared${flags.some((f) => f.level === "red") ? "; get it checked by a doctor or physiotherapist" : ""}.`,
		);
	if (input.deload?.recommend)
		focus.push(
			`Take a deload week: ${input.deload.signals
				.filter((s) => s.hit)
				.map((s) => lowerFirst(SIGNAL_TEXT[s.code]))
				.join("; ")}.`,
		);
	else if (input.nextWeek?.phase === "deload")
		focus.push(
			`Week ${input.nextWeek.week} is a planned deload: half the sets, lighter loads.`,
		);
	else if (input.nextWeek)
		focus.push(
			`Week ${input.nextWeek.week} (${input.nextWeek.phase.replace("_", "-")}): hit every planned session.`,
		);
	const plateaued = input.lifts.filter(
		(l) => l.plateau && !flaggedLift(l.exerciseId),
	);
	if (plateaued.length && !input.deload?.recommend)
		focus.push(
			`Try a fix for ${plateaued.map((l) => l.name).join(", ")}: a rep-range change, a close variation or a volume change.`,
		);
	const bringUp = under.filter((v) => !flaggedGroup(v.group));
	if (bringUp.length)
		focus.push(
			`Bring ${bringUp.map((v) => v.group).join(", ")} up toward target.`,
		);
	const run = input.running;
	if (run) {
		const { gates } = run;
		const amount = `${run.runsDone} run${run.runsDone === 1 ? "" : "s"}, ${run.minutes} min${run.km > 0 ? `, ${run.km} km` : ""}`;
		if (
			run.runsDone > 0 &&
			gates.amber + gates.red === 0 &&
			gates.unchecked === 0
		)
			improved.push(`Running: ${amount}, every pain check green.`);
		else if (run.runsDone > 0) improved.push(`Running: ${amount}.`);
		if (run.runsPlanned != null && run.runsDone < run.runsPlanned)
			stalled.push(
				`${run.runsDone} of ${run.runsPlanned} planned runs done; missed runs are skipped, not made up.`,
			);
		if (gates.amber + gates.red > 0)
			stalled.push(
				`Pain checks after runs: ${gates.amber} amber, ${gates.red} red.`,
			);
		if (run.gate === "red")
			focus.push(
				`Running is paused${run.restUntil ? ` until ${run.restUntil}` : ""} after a red pain check, then restarts two levels back.`,
			);
		else if (run.gate === "amber")
			focus.push(
				"After the amber check the run plan holds and the next run is at least 30 % shorter.",
			);
		else if (run.level)
			focus.push(`Running: ${run.level}; two green checks move you on.`);
		if (run.physio)
			focus.push(
				"Two red pain checks in four weeks: book a physiotherapist before running more.",
			);
		if (gates.unchecked > 0)
			focus.push(
				"Log a pain check after each run and the next morning: the plan only moves up on green checks.",
			);
	}
	if (input.readinessAvg != null && input.readinessAvg < 3)
		focus.push("Readiness has been low: prioritise sleep before adding work.");

	return { ...input, improved, stalled, focus };
}
