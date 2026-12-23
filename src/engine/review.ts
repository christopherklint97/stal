// Weekly review facts: what improved, what stalled, next week's focus. Every number here comes
// from the engine (trends, projections, volume, deload check); the coach model only rephrases
// them (03 §2: "the LLM explains, the engine computes"). Without a model these lines are the
// review. Active pain flags shape the focus: nothing suggests more work for a flagged area
// (02 §7), and the flag itself is the first focus line.
import type { Group, Phase } from "./comeback.ts";
import { type DeloadCheck, SIGNAL_TEXT } from "./fatigue.ts";
import { type Region, regionCoversGroup } from "./red-flags.ts";
import { groupName, num, regionName, tr } from "./text.ts";
import { UNDER_TARGET } from "./volume.ts";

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
	/** The plan's sessions done; without a programme, every workout. */
	sessionsDone: number;
	sessionsPlanned: number;
	/** Workouts besides the planned ones (not in reviews made before it was counted). */
	sessionsOther?: number;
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

const kg = (n: number) => `${num(Math.round(n * 10) / 10)} kg`;

const PR_KIND_SV: Record<string, string> = {
	e1rm: "e1RM",
	weight: "tyngsta vikt",
	reps: "reps",
	volume: "setvolym",
};

const PHASE_SV: Record<string, string> = {
	ramp_in: "upptrappning",
	build: "uppbyggnad",
	deload: "deload",
};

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
				tr({
					en: `${l.name}: e1RM flat around ${kg(l.current)} for 4+ weeks.`,
					sv: `${l.name}: e1RM står still kring ${kg(l.current)} i 4+ veckor.`,
				}),
			);
		else if (l.weekChange != null && l.weekChange > 0.05)
			improved.push(
				tr({
					en: `${l.name}: e1RM up ${kg(l.weekChange)} to ${kg(l.current)}${l.projected4w != null ? `, on track for about ${kg(l.projected4w)} in 4 weeks` : ""}.`,
					sv: `${l.name}: e1RM upp ${kg(l.weekChange)} till ${kg(l.current)}${l.projected4w != null ? `, på väg mot ungefär ${kg(l.projected4w)} om 4 veckor` : ""}.`,
				}),
			);
		else if (l.weekChange != null && l.weekChange < -0.05)
			stalled.push(
				tr({
					en: `${l.name}: e1RM down ${kg(-l.weekChange)} to ${kg(l.current)}.`,
					sv: `${l.name}: e1RM ner ${kg(-l.weekChange)} till ${kg(l.current)}.`,
				}),
			);
	}
	for (const pr of input.prs.slice(0, 3))
		improved.push(
			tr({
				en: `New ${pr.kind} record on ${pr.name}: ${pr.kind === "reps" ? pr.value : kg(pr.value)}.`,
				sv: `Nytt PB (${PR_KIND_SV[pr.kind] ?? pr.kind}) i ${pr.name}: ${pr.kind === "reps" ? pr.value : kg(pr.value)}.`,
			}),
		);

	if (input.sessionsPlanned > 0) {
		const other = input.sessionsOther ?? 0;
		const line = tr({
			en: `${input.sessionsDone} of ${input.sessionsPlanned} planned sessions done${other ? `, and ${other} other ${other === 1 ? "workout" : "workouts"}` : ""}.`,
			sv: `${input.sessionsDone} av ${input.sessionsPlanned} planerade pass gjorda${other ? `, och ${other} ${other === 1 ? "annat" : "andra"} pass` : ""}.`,
		});
		(input.sessionsDone >= input.sessionsPlanned ? improved : stalled).push(
			line,
		);
	}

	const under = input.volume.filter(
		(v) => v.target > 0 && v.done < v.target * UNDER_TARGET,
	);
	if (under.length)
		stalled.push(
			tr({
				en: `Under target volume: ${under.map((v) => `${v.group} ${Math.round(v.done)}/${v.target}`).join(", ")}.`,
				sv: `Under målvolym: ${under.map((v) => `${groupName(v.group)} ${Math.round(v.done)}/${v.target}`).join(", ")}.`,
			}),
		);

	const flags = input.painFlags;
	const flaggedGroup = (g: Group) =>
		flags.some((f) => regionCoversGroup(f.region, g));
	const flaggedLift = (id: string) => flags.some((f) => covers(id, f.region));
	if (flags.length)
		focus.push(
			tr({
				en: `Pain flag on your ${[...new Set(flags.map((f) => f.region.replace("_", " ")))].join(", ")}: no added work there until it's cleared${flags.some((f) => f.level === "red") ? "; get it checked by a doctor or physiotherapist" : ""}.`,
				sv: `Smärtflagga på ${[...new Set(flags.map((f) => regionName(f.region)))].join(", ")}: inget extra arbete där förrän den är borttagen${flags.some((f) => f.level === "red") ? "; låt en läkare eller fysioterapeut undersöka det" : ""}.`,
			}),
		);
	if (input.deload?.recommend)
		focus.push(
			`${tr({ en: "Take a deload week", sv: "Ta en deloadvecka" })}: ${input.deload.signals
				.filter((s) => s.hit)
				.map((s) => lowerFirst(SIGNAL_TEXT[s.code]))
				.join("; ")}.`,
		);
	else if (input.nextWeek?.phase === "deload")
		focus.push(
			tr({
				en: `Week ${input.nextWeek.week} is a planned deload: half the sets, lighter loads.`,
				sv: `Vecka ${input.nextWeek.week} är en planerad deload: halva seten, lättare vikter.`,
			}),
		);
	else if (input.nextWeek)
		focus.push(
			tr({
				en: `Week ${input.nextWeek.week} (${input.nextWeek.phase.replace("_", "-")}): hit every planned session.`,
				sv: `Vecka ${input.nextWeek.week} (${PHASE_SV[input.nextWeek.phase] ?? input.nextWeek.phase}): gör alla planerade pass.`,
			}),
		);
	const plateaued = input.lifts.filter(
		(l) => l.plateau && !flaggedLift(l.exerciseId),
	);
	if (plateaued.length && !input.deload?.recommend)
		focus.push(
			tr({
				en: `Try a fix for ${plateaued.map((l) => l.name).join(", ")}: a rep-range change, a close variation or a volume change.`,
				sv: `Prova en åtgärd för ${plateaued.map((l) => l.name).join(", ")}: ändrat repintervall, en närliggande variant eller ändrad volym.`,
			}),
		);
	const bringUp = under.filter((v) => !flaggedGroup(v.group));
	if (bringUp.length)
		focus.push(
			tr({
				en: `Bring ${bringUp.map((v) => v.group).join(", ")} up toward target.`,
				sv: `Öka ${bringUp.map((v) => groupName(v.group)).join(", ")} mot målet.`,
			}),
		);
	const run = input.running;
	if (run) {
		const { gates } = run;
		const amount = tr({
			en: `${run.runsDone} run${run.runsDone === 1 ? "" : "s"}, ${run.minutes} min${run.km > 0 ? `, ${run.km} km` : ""}`,
			sv: `${run.runsDone} löppass, ${run.minutes} min${run.km > 0 ? `, ${num(run.km)} km` : ""}`,
		});
		if (
			run.runsDone > 0 &&
			gates.amber + gates.red === 0 &&
			gates.unchecked === 0
		)
			improved.push(
				tr({
					en: `Running: ${amount}, every pain check green.`,
					sv: `Löpning: ${amount}, alla smärtkontroller gröna.`,
				}),
			);
		else if (run.runsDone > 0)
			improved.push(
				tr({ en: `Running: ${amount}.`, sv: `Löpning: ${amount}.` }),
			);
		if (run.runsPlanned != null && run.runsDone < run.runsPlanned)
			stalled.push(
				tr({
					en: `${run.runsDone} of ${run.runsPlanned} planned runs done; missed runs are skipped, not made up.`,
					sv: `${run.runsDone} av ${run.runsPlanned} planerade löppass gjorda; missade pass hoppas över, de tas inte igen.`,
				}),
			);
		if (gates.amber + gates.red > 0)
			stalled.push(
				tr({
					en: `Pain checks after runs: ${gates.amber} amber, ${gates.red} red.`,
					sv: `Smärtkontroller efter löpning: ${gates.amber} gula, ${gates.red} röda.`,
				}),
			);
		if (run.gate === "red")
			focus.push(
				tr({
					en: `Running is paused${run.restUntil ? ` until ${run.restUntil}` : ""} after a red pain check, then restarts two levels back.`,
					sv: `Löpningen är pausad${run.restUntil ? ` till ${run.restUntil}` : ""} efter en röd smärtkontroll och börjar sedan om två steg tillbaka.`,
				}),
			);
		else if (run.gate === "amber")
			focus.push(
				tr({
					en: "After the amber check the run plan holds and the next run is at least 30 % shorter.",
					sv: "Efter den gula kontrollen står löpplanen still och nästa löppass blir minst 30 % kortare.",
				}),
			);
		else if (run.level)
			focus.push(
				tr({
					en: `Running: ${run.level}; two green checks move you on.`,
					sv: `Löpning: ${run.level}; två gröna kontroller tar dig vidare.`,
				}),
			);
		if (run.physio)
			focus.push(
				tr({
					en: "Two red pain checks in four weeks: book a physiotherapist before running more.",
					sv: "Två röda smärtkontroller på fyra veckor: boka en fysioterapeut innan du springer mer.",
				}),
			);
		if (gates.unchecked > 0)
			focus.push(
				tr({
					en: "Log a pain check after each run and the next morning: the plan only moves up on green checks.",
					sv: "Logga en smärtkontroll efter varje löppass och morgonen efter: planen går bara uppåt på gröna kontroller.",
				}),
			);
	}
	if (input.readinessAvg != null && input.readinessAvg < 3)
		focus.push(
			tr({
				en: "Readiness has been low: prioritise sleep before adding work.",
				sv: "Dagsformen har varit låg: prioritera sömn innan du lägger på mer.",
			}),
		);

	return { ...input, improved, stalled, focus };
}
