// Hard limits every plan draft must pass before the user can apply it, whether the coach or the
// engine wrote it (03 §2: the model proposes, the engine validates, the user decides). Pure: the
// server builds a snapshot of the remaining plan and the facts below, this module answers.
//
// Limits and their sources:
// - sets 1–5 per exercise per session (MAX_SETS_PER_SLOT), reps 1–30, rep min ≤ max.
// - RIR ≥ 1 on compounds, ≥ 2 on spine-loading lifts (02 §1.5; §8.3 constraints).
// - Weekly direct sets per group stay within 8–20 for major groups (≤ 12 for minor) in build
//   weeks; a change may move toward the band but not further out (02 §1.2, §8.3). The current
//   week counts the sets already logged in it, so a mid-week change sees the whole week.
// - Ramp-in weeks may not exceed their own planned volume per group: the ramp-in is the gentle
//   re-entry (02 §2.4 format), so no draft makes it harder than planned.
// - ≤ 10 direct sets per group in one session (Schoenfeld 2017 / Pelland 2026 per-session
//   ceiling, 02 §1.2 [M]; the exact number is a design choice).
// - A fixed load may not exceed the last logged top set by more than 10 % (MAX_JUMP, the same
//   cap progression uses) and needs logged history to compare against.
// - Deloads are not overridden: deload weeks keep their reduced plan, and nothing may add work
//   while a reactive deload is recommended (02 §2.3): no increases, no new routines, no swaps to a
//   more demanding exercise.
// - Pain flags: a red region blocks added load and swapping in exercises that train it; an amber
//   region blocks increases, new routines that train it and swaps to a more demanding exercise
//   that trains it (02 §7).
// - Swaps stay within the same muscle group.
import { type Group, MAX_SETS_PER_SLOT, type Phase } from "./comeback.ts";
import { groupWeights } from "./groups.ts";
import {
	type HealthCtx,
	type HealthDraftPayload,
	isHealthDraft,
	validateHealthDraft,
} from "./health/drafts.ts";
import { loadsSpine, type Region, regionCovers } from "./red-flags.ts";
import type { RunnerAdd } from "./run/strength.ts";
import {
	type RunCtx,
	type RunDraftPayload,
	validateRunDraft,
} from "./run/validate-run.ts";
import type { LoadType } from "./settings.ts";
import { DEFAULT_RIR, MAX_JUMP } from "./suggest.ts";
import { groupName, num, regionName, tr } from "./text.ts";
import { BOUNDS, MAJOR, type MuscleMap } from "./volume.ts";

export const MAX_REPS = 30;
export const MAX_SESSION_GROUP_SETS = 10;
export const MAX_ROUTINE_EXERCISES = 10;
export const MIN_RIR_COMPOUND = 1;
export const MIN_RIR_SPINAL = 2;
/** Further from failure than this is no longer training; the plan itself goes up to 4. */
export const MAX_RIR = 5;
const SPINAL = /squat|deadlift|good_?morning/i;

export type ExerciseInfo = {
	id: string;
	name: string;
	primary: readonly string[];
	secondary: readonly string[];
	mechanic: string | null;
	archived: boolean;
	loadType: LoadType;
	/** Dataset category (strength, cardio, stretching, ...); only strength-type work is planned. */
	category?: string;
};

/** Categories the lifting plan doesn't schedule (running has its own plan, run/plan.ts). */
const NOT_PLANNED = new Set(["cardio", "stretching"]);

export type PlanItem = {
	/** Routine-exercise row id (snapshots of the stored plan). */
	id?: string;
	exerciseId: string;
	sets: number;
	repMin: number;
	repMax: number;
	targetRir: number | null;
	targetLoadKg: number | null;
};

export type PlanSession = {
	routineId: string;
	week: number;
	day: number;
	title: string;
	exercises: PlanItem[];
};

export type PlanWeek = {
	week: number;
	phase: Phase;
	/** Planned deload, or the week a reactive deload was applied to. */
	deload: boolean;
	sessions: PlanSession[];
};

/** The not-yet-done part of the active programme, from the current week on. */
export type PlanSnapshot = {
	programmeId: string;
	daysPerWeek: number;
	currentWeek: number;
	lastWeek: number;
	weeks: PlanWeek[];
	/** Working sets already logged in the current week's finished sessions, per exercise. */
	doneThisWeek: readonly DoneSets[];
	/** A reactive deload the engine recommends but the user hasn't taken. */
	deloadRecommended: boolean;
};

export type DoneSets = { exerciseId: string; sets: number };

export type ExerciseChanges = {
	sets?: number;
	repMin?: number;
	repMax?: number;
	targetRir?: number;
	/** null clears a fixed load (back to engine suggestions). */
	targetLoadKg?: number | null;
};

export type DraftPayload =
	| { kind: "tweak_exercise"; exerciseId: string; changes: ExerciseChanges }
	| { kind: "swap_exercise"; fromExerciseId: string; toExerciseId: string }
	| {
			kind: "new_routine";
			name: string;
			exercises: (PlanItem & { restSeconds?: number })[];
	  }
	| { kind: "days_per_week"; days: number }
	/** Runner-strength accessories the engine adds to build weeks (run/strength.ts). */
	| { kind: "runner_strength"; adds: RunnerAdd[] }
	| RunDraftPayload
	/** Health & energy goal (health/drafts.ts). */
	| HealthDraftPayload;

export type DraftKind = DraftPayload["kind"];

export type Violation = { code: string; message: string; exerciseId?: string };

export type Change = {
	exerciseId: string | null;
	field: string;
	before: string | number | null;
	after: string | number | null;
	/** Planned sessions the change touches. */
	sessions: number;
};

export type Validation = {
	ok: boolean;
	violations: Violation[];
	warnings: string[];
	changes: Change[];
};

export type ValidateCtx = {
	plan: PlanSnapshot | null;
	exercise: (id: string) => ExerciseInfo | undefined;
	/** Heaviest working set of the latest exposure, kg. */
	lastTopKg: (id: string) => number | null;
	painFlags: readonly { region: Region; level: "red" | "amber" }[];
	/** The run plan's facts for running drafts; null without a run plan. */
	run?: RunCtx | null;
	/** The Health & energy week for health drafts; null for other goals. */
	health?: HealthCtx | null;
};

/** One edit to one routine exercise, for the server to write. */
export type Edit = { routineId: string; before: PlanItem; after: PlanItem };

const isCompound = (ex: ExerciseInfo) => ex.mechanic !== "isolation";
const minRir = (ex: ExerciseInfo) =>
	SPINAL.test(ex.id) ? MIN_RIR_SPINAL : isCompound(ex) ? MIN_RIR_COMPOUND : 0;

export const musclesOf =
	(exercise: ValidateCtx["exercise"]): MuscleMap =>
	(id) => {
		const ex = exercise(id);
		return ex ? { primary: ex.primary, secondary: ex.secondary } : undefined;
	};

function directGroups(ex: ExerciseInfo): Group[] {
	return [...groupWeights(ex.primary, ex.secondary)]
		.filter(([, w]) => w === 1)
		.map(([g]) => g);
}

function directByGroup(
	items: readonly DoneSets[],
	exercise: ValidateCtx["exercise"],
): Partial<Record<Group, number>> {
	const out: Partial<Record<Group, number>> = {};
	for (const it of items) {
		const ex = exercise(it.exerciseId);
		if (!ex) continue;
		for (const g of directGroups(ex)) out[g] = (out[g] ?? 0) + it.sets;
	}
	return out;
}

/**
 * Harder than before: sets up, fewer reps in reserve, a fixed load heavier than the planned one
 * (without one: than the last top set, `lastKg`), or so few reps that the load goes up. An empty
 * RIR is what the engine plans for it (DEFAULT_RIR), so clearing or setting one compares against
 * that.
 */
function isHarder(
	before: PlanItem,
	after: PlanItem,
	lastKg: number | null,
): boolean {
	const kg = before.targetLoadKg ?? lastKg;
	return (
		after.sets > before.sets ||
		(after.targetRir ?? DEFAULT_RIR) < (before.targetRir ?? DEFAULT_RIR) ||
		(after.targetLoadKg != null && (kg == null || after.targetLoadKg > kg)) ||
		after.repMax < before.repMin
	);
}

/**
 * More work than before: harder, or more reps. A higher rep range means lighter loads at the
 * same effort, so the ramp-in allows it, but a sore joint or a due deload shouldn't get it.
 */
const isIncrease = (
	before: PlanItem,
	after: PlanItem,
	lastKg: number | null,
): boolean =>
	isHarder(before, after, lastKg) ||
	after.repMin > before.repMin ||
	after.repMax > before.repMax;

/** Item-level limits shared by tweaks, swaps and new routines. */
function checkItem(
	it: PlanItem,
	ex: ExerciseInfo,
	ctx: ValidateCtx,
	out: Violation[],
): void {
	const v = (code: string, message: string) =>
		out.push({ code, message, exerciseId: it.exerciseId });
	if (!Number.isInteger(it.sets) || it.sets < 1 || it.sets > MAX_SETS_PER_SLOT)
		v(
			"sets_range",
			tr({
				en: `${ex.name}: sets must be 1–${MAX_SETS_PER_SLOT} per session.`,
				sv: `${ex.name}: 1–${MAX_SETS_PER_SLOT} set per pass.`,
			}),
		);
	if (
		!Number.isInteger(it.repMin) ||
		!Number.isInteger(it.repMax) ||
		it.repMin < 1 ||
		it.repMax > MAX_REPS ||
		it.repMin > it.repMax
	)
		v(
			"reps_range",
			tr({
				en: `${ex.name}: reps must be 1–${MAX_REPS} with min ≤ max.`,
				sv: `${ex.name}: reps ska vara 1–${MAX_REPS}, med min ≤ max.`,
			}),
		);
	if (it.targetRir != null && it.targetRir < minRir(ex))
		v(
			"rir_floor",
			tr({
				en: `${ex.name}: keep at least ${minRir(ex)} rep${minRir(ex) === 1 ? "" : "s"} in reserve${SPINAL.test(ex.id) ? " on spine-loading lifts" : " on compound lifts"}.`,
				sv: `${ex.name}: spara minst ${minRir(ex)} ${minRir(ex) === 1 ? "rep" : "reps"} kvar${SPINAL.test(ex.id) ? " i lyft som belastar ryggen" : " i basövningar"}.`,
			}),
		);
	if (it.targetRir != null && it.targetRir > MAX_RIR)
		v(
			"rir_ceiling",
			tr({
				en: `${ex.name}: at most ${MAX_RIR} reps in reserve; more than that is too light to count.`,
				sv: `${ex.name}: högst ${MAX_RIR} reps kvar; mer än så är för lätt för att räknas.`,
			}),
		);
	if (it.targetLoadKg != null) {
		const last = ctx.lastTopKg(it.exerciseId);
		if (last == null)
			v(
				"load_no_history",
				tr({
					en: `${ex.name}: no logged sets to base a fixed load on; leave the load to the engine.`,
					sv: `${ex.name}: inga loggade set att basera en fast vikt på; låt motorn välja vikt.`,
				}),
			);
		else if (it.targetLoadKg > last * (1 + MAX_JUMP) + 1e-9)
			v(
				"load_jump",
				tr({
					en: `${ex.name}: ${it.targetLoadKg} kg is more than ${Math.round(MAX_JUMP * 100)} % over the last top set (${last} kg).`,
					sv: `${ex.name}: ${num(it.targetLoadKg)} kg är mer än ${Math.round(MAX_JUMP * 100)} % över senaste toppsetet (${num(last)} kg).`,
				}),
			);
		if (it.targetLoadKg <= 0 || it.targetLoadKg > 500)
			v(
				"load_range",
				tr({
					en: `${ex.name}: load must be between 0 and 500 kg.`,
					sv: `${ex.name}: vikten ska vara mellan 0 och 500 kg.`,
				}),
			);
	}
}

function flagsCovering(ex: ExerciseInfo, ctx: ValidateCtx) {
	return ctx.painFlags.filter((f) => regionCovers(f.region, ex));
}

/** How demanding an exercise is: isolation < compound < spine-loading. */
const demand = (ex: ExerciseInfo) =>
	loadsSpine(ex.id) ? 2 : isCompound(ex) ? 1 : 0;

/** Volume limits over a whole plan, before vs after. */
function checkVolume(
	before: PlanSnapshot,
	after: PlanSnapshot,
	ctx: ValidateCtx,
	out: Violation[],
): void {
	const seen = new Set<string>();
	const push = (code: string, message: string) => {
		if (seen.has(message)) return;
		seen.add(message);
		out.push({ code, message });
	};
	for (const wa of after.weeks) {
		const wb = before.weeks.find((w) => w.week === wa.week);
		if ((wa.phase === "build" || wa.phase === "ramp_in") && !wa.deload) {
			// The current week's total includes what is already logged, before and after alike.
			const done = wa.week === after.currentWeek ? after.doneThisWeek : [];
			const a = directByGroup(
				[...done, ...wa.sessions.flatMap((s) => s.exercises)],
				ctx.exercise,
			);
			const b = directByGroup(
				[...done, ...(wb?.sessions.flatMap((s) => s.exercises) ?? [])],
				ctx.exercise,
			);
			for (const g of new Set([
				...Object.keys(a),
				...Object.keys(b),
			]) as Set<Group>) {
				const na = a[g] ?? 0;
				const nb = b[g] ?? 0;
				if (wa.phase === "ramp_in") {
					if (na > nb)
						push(
							"volume_ramp_in",
							tr({
								en: `${g}: ${na} direct sets in ramp-in week ${wa.week} is more than its planned ${nb}; the ramp-in stays as planned.`,
								sv: `${groupName(g, true)}: ${num(na)} direkta set i upptrappningsvecka ${wa.week} är fler än planerade ${num(nb)}; upptrappningen följer planen.`,
							}),
						);
					continue;
				}
				const [lo, hi] = MAJOR.includes(g)
					? BOUNDS.major
					: [0, BOUNDS.minor[1]];
				if (na > hi && na > nb)
					push(
						"volume_max",
						tr({
							en: `${g}: ${na} direct sets a week is over the ${hi}-set ceiling.`,
							sv: `${groupName(g, true)}: ${num(na)} direkta set i veckan är över taket på ${hi} set.`,
						}),
					);
				if (na < lo && na < nb)
					push(
						"volume_min",
						tr({
							en: `${g}: ${na} direct sets a week is under the ${lo}-set floor.`,
							sv: `${groupName(g, true)}: ${num(na)} direkta set i veckan är under golvet på ${lo} set.`,
						}),
					);
			}
		}
		for (const sa of wa.sessions) {
			const sb = wb?.sessions.find((s) => s.routineId === sa.routineId);
			const a = directByGroup(sa.exercises, ctx.exercise);
			const b = directByGroup(sb?.exercises ?? [], ctx.exercise);
			for (const [g, n] of Object.entries(a) as [Group, number][])
				if (n > MAX_SESSION_GROUP_SETS && n > (b[g] ?? 0))
					push(
						"session_volume",
						tr({
							en: `${g}: ${n} direct sets in one session is over ${MAX_SESSION_GROUP_SETS}; spread them over the week.`,
							sv: `${groupName(g, true)}: ${num(n)} direkta set i ett pass är över ${MAX_SESSION_GROUP_SETS}; sprid ut dem över veckan.`,
						}),
					);
		}
	}
}

/** Apply a tweak or swap to the plan; deload weeks keep their reduced plan for tweaks. */
export function applyToPlan(
	plan: PlanSnapshot,
	payload: Extract<DraftPayload, { kind: "tweak_exercise" | "swap_exercise" }>,
	ctx: Pick<ValidateCtx, "exercise">,
): { plan: PlanSnapshot; edits: Edit[]; skippedDeloadSessions: number } {
	const edits: Edit[] = [];
	let skipped = 0;
	const weeks = plan.weeks.map((w) => ({
		...w,
		sessions: w.sessions.map((s) => ({
			...s,
			exercises: s.exercises.map((it) => {
				if (payload.kind === "tweak_exercise") {
					if (it.exerciseId !== payload.exerciseId) return it;
					if (w.deload) {
						skipped++;
						return it;
					}
					const after = { ...it, ...payload.changes };
					edits.push({ routineId: s.routineId, before: it, after });
					return after;
				}
				if (it.exerciseId !== payload.fromExerciseId) return it;
				const to = ctx.exercise(payload.toExerciseId);
				const floor = to ? minRir(to) : 0;
				const after: PlanItem = {
					...it,
					exerciseId: payload.toExerciseId,
					targetLoadKg: null,
					targetRir:
						it.targetRir == null ? null : Math.max(floor, it.targetRir),
				};
				edits.push({ routineId: s.routineId, before: it, after });
				return after;
			}),
		})),
	}));
	return { plan: { ...plan, weeks }, edits, skippedDeloadSessions: skipped };
}

/** The plan with runner-strength additions appended to their sessions. */
export function addToPlan(
	plan: PlanSnapshot,
	adds: readonly RunnerAdd[],
): PlanSnapshot {
	return {
		...plan,
		weeks: plan.weeks.map((w) => ({
			...w,
			sessions: w.sessions.map((s) => ({
				...s,
				exercises: [
					...s.exercises,
					...adds
						.filter((a) => a.routineId === s.routineId)
						.map((a) => ({
							exerciseId: a.exerciseId,
							sets: a.sets,
							repMin: a.repMin,
							repMax: a.repMax,
							targetRir: a.targetRir,
							targetLoadKg: null,
						})),
				],
			})),
		})),
	};
}

const FIELDS = [
	"sets",
	"repMin",
	"repMax",
	"targetRir",
	"targetLoadKg",
] as const;

export function validateDraft(
	payload: DraftPayload,
	ctx: ValidateCtx,
): Validation {
	const violations: Violation[] = [];
	const warnings: string[] = [];
	const changes: Change[] = [];
	const done = () => ({
		ok: violations.length === 0,
		violations,
		warnings,
		changes,
	});
	const known = (id: string, inPlan = false): ExerciseInfo | null => {
		const ex = ctx.exercise(id);
		if (!ex) {
			violations.push({
				code: "unknown_exercise",
				message: tr({
					en: `Unknown exercise "${id}".`,
					sv: `Okänd övning "${id}".`,
				}),
				exerciseId: id,
			});
			return null;
		}
		if (ex.category && NOT_PLANNED.has(ex.category)) {
			violations.push({
				code: "not_strength",
				message: tr({
					en: `${ex.name} is ${ex.category}; only strength training can be planned for now.`,
					sv: `${ex.name} är inte styrketräning (${ex.category}); bara styrkeövningar kan planeras än så länge.`,
				}),
				exerciseId: id,
			});
			return null;
		}
		// Archiving hides an exercise from new plans; what's already planned can still be edited.
		if (ex.archived && !inPlan) {
			violations.push({
				code: "archived_exercise",
				message: tr({
					en: `${ex.name} is archived.`,
					sv: `${ex.name} är dold.`,
				}),
				exerciseId: id,
			});
			return null;
		}
		return ex;
	};

	if (
		payload.kind === "move_run" ||
		payload.kind === "run_goal" ||
		payload.kind === "run_type"
	)
		return validateRunDraft(payload, ctx.run ?? null);
	if (isHealthDraft(payload))
		return validateHealthDraft(payload, ctx.health ?? null);

	if (payload.kind === "new_routine") {
		const name = payload.name.trim();
		if (name.length < 1 || name.length > 60)
			violations.push({
				code: "name",
				message: tr({
					en: "Routine name must be 1–60 characters.",
					sv: "Rutinens namn ska vara 1–60 tecken.",
				}),
			});
		if (
			payload.exercises.length < 1 ||
			payload.exercises.length > MAX_ROUTINE_EXERCISES
		)
			violations.push({
				code: "exercise_count",
				message: tr({
					en: `A routine needs 1–${MAX_ROUTINE_EXERCISES} exercises.`,
					sv: `En rutin behöver 1–${MAX_ROUTINE_EXERCISES} övningar.`,
				}),
			});
		for (const it of payload.exercises) {
			const ex = known(it.exerciseId);
			if (!ex) continue;
			checkItem(it, ex, ctx, violations);
			// A new routine is added work: any pain flag on what it trains blocks it.
			for (const f of flagsCovering(ex, ctx))
				violations.push({
					code: f.level === "red" ? "pain_red" : "pain_amber",
					message:
						f.level === "red"
							? tr({
									en: `${ex.name} trains your ${f.region}, which has an active pain flag. Get it checked first.`,
									sv: `${ex.name} belastar ${regionName(f.region)}, som har en aktiv smärtflagga. Låt någon kolla det först.`,
								})
							: tr({
									en: `${ex.name} trains your ${f.region}, which has an active pain flag; no added work there until it's cleared.`,
									sv: `${ex.name} belastar ${regionName(f.region)}, som har en aktiv smärtflagga; inget extra arbete där förrän den är borttagen.`,
								}),
					exerciseId: ex.id,
				});
			changes.push({
				exerciseId: ex.id,
				field: "add",
				before: null,
				after: `${it.sets}×${it.repMin}–${it.repMax}`,
				sessions: 1,
			});
		}
		const groups = directByGroup(payload.exercises, ctx.exercise);
		for (const [g, n] of Object.entries(groups))
			if (n > MAX_SESSION_GROUP_SETS)
				violations.push({
					code: "session_volume",
					message: tr({
						en: `${g}: ${n} direct sets in one session is over ${MAX_SESSION_GROUP_SETS}.`,
						sv: `${groupName(g, true)}: ${num(n)} direkta set i ett pass är över ${MAX_SESSION_GROUP_SETS}.`,
					}),
				});
		if (ctx.plan?.deloadRecommended)
			violations.push({
				code: "deload_pending",
				message: tr({
					en: "A deload is recommended right now; nothing adds work until it's done.",
					sv: "En deload rekommenderas just nu; inget extra arbete läggs till förrän den är klar.",
				}),
			});
		else if (
			ctx.plan?.weeks.find((w) => w.week === ctx.plan?.currentWeek)?.deload
		)
			warnings.push(
				tr({
					en: "You're in a deload week: save this for after it, it isn't scheduled.",
					sv: "Du är i en deloadvecka: spara det här till efteråt, det är inte inplanerat.",
				}),
			);
		return done();
	}

	const plan = ctx.plan;
	if (!plan) {
		violations.push({
			code: "no_programme",
			message: tr({
				en: "There is no active programme to change.",
				sv: "Det finns inget aktivt program att ändra.",
			}),
		});
		return done();
	}

	if (payload.kind === "runner_strength") {
		if (payload.adds.length === 0)
			violations.push({
				code: "no_change",
				message: tr({
					en: "The plan already trains everything running needs.",
					sv: "Planen tränar redan allt som löpningen behöver.",
				}),
			});
		const after = addToPlan(plan, payload.adds);
		const seen = new Set<string>();
		for (const a of payload.adds) {
			const ex = known(a.exerciseId);
			if (!ex) continue;
			const it: PlanItem = { ...a, targetLoadKg: null };
			const w = plan.weeks.find((x) => x.week === a.week);
			const s = w?.sessions.find((x) => x.routineId === a.routineId);
			if (!w || !s)
				violations.push({
					code: "not_in_plan",
					message: tr({
						en: `Week ${a.week}: that session isn't in the remaining plan.`,
						sv: `Vecka ${a.week}: det passet finns inte i resten av planen.`,
					}),
					exerciseId: ex.id,
				});
			else if (w.phase !== "build" || w.deload)
				violations.push({
					code: "not_build_week",
					message: tr({
						en: `Week ${a.week} is a ${w.deload ? "deload" : "ramp-in"} week and keeps its planned volume.`,
						sv: `Vecka ${a.week} är en ${w.deload ? "deloadvecka" : "upptrappningsvecka"} och behåller sin planerade volym.`,
					}),
					exerciseId: ex.id,
				});
			else if (s.exercises.some((e) => e.exerciseId === ex.id))
				violations.push({
					code: "duplicate",
					message: tr({
						en: `${ex.name} is already in ${s.title} (week ${w.week}).`,
						sv: `${ex.name} finns redan i ${s.title} (vecka ${w.week}).`,
					}),
					exerciseId: ex.id,
				});
			else if (s.exercises.length >= MAX_ROUTINE_EXERCISES)
				violations.push({
					code: "exercise_count",
					message: tr({
						en: `${s.title} (week ${w.week}) already has ${MAX_ROUTINE_EXERCISES} exercises.`,
						sv: `${s.title} (vecka ${w.week}) har redan ${MAX_ROUTINE_EXERCISES} övningar.`,
					}),
					exerciseId: ex.id,
				});
			if (seen.has(ex.id)) continue;
			seen.add(ex.id);
			checkItem(it, ex, ctx, violations);
			for (const f of flagsCovering(ex, ctx))
				violations.push({
					code: f.level === "red" ? "pain_red" : "pain_amber",
					message: tr({
						en: `${ex.name} trains your ${f.region}, which has an active pain flag; no added work there until it's cleared.`,
						sv: `${ex.name} belastar ${regionName(f.region)}, som har en aktiv smärtflagga; inget extra arbete där förrän den är borttagen.`,
					}),
					exerciseId: ex.id,
				});
			changes.push({
				exerciseId: ex.id,
				field: "add",
				before: null,
				after: `${a.sets}×${a.repMin}–${a.repMax}`,
				sessions: payload.adds.filter((x) => x.exerciseId === ex.id).length,
			});
		}
		if (plan.deloadRecommended)
			violations.push({
				code: "deload_pending",
				message: tr({
					en: "A deload is recommended right now; nothing adds work until it's done.",
					sv: "En deload rekommenderas just nu; inget extra arbete läggs till förrän den är klar.",
				}),
			});
		checkVolume(plan, after, ctx, violations);
		warnings.push(
			tr({
				en: "Leg sets go up, so running holds its weekly time for the week they start (one at a time).",
				sv: "Benseten ökar, så löpningen håller sin veckotid den vecka de börjar (en i taget).",
			}),
		);
		return done();
	}

	if (payload.kind === "days_per_week") {
		const d = payload.days;
		if (!Number.isInteger(d) || d < 3 || d > 6)
			violations.push({
				code: "days_range",
				message: tr({
					en: "Programmes run 3–6 days a week.",
					sv: "Program går 3–6 dagar i veckan.",
				}),
			});
		else if (d === plan.daysPerWeek)
			violations.push({
				code: "no_change",
				message: tr({
					en: `The plan already runs ${d} days a week.`,
					sv: `Planen har redan ${d} dagar i veckan.`,
				}),
			});
		const future = plan.weeks.filter((w) => w.week > plan.currentWeek);
		if (future.length === 0)
			violations.push({
				code: "no_weeks_left",
				message: tr({
					en: "No weeks left after this one; start the next block with the new day count instead.",
					sv: "Inga veckor kvar efter den här; starta nästa block med det nya antalet dagar i stället.",
				}),
			});
		else {
			warnings.push(
				tr({
					en: `Applies from week ${plan.currentWeek + 1}; this week stays as planned and deload weeks stay where they are.`,
					sv: `Gäller från vecka ${plan.currentWeek + 1}; den här veckan följer planen och deloadveckor ligger kvar där de är.`,
				}),
			);
			warnings.push(
				tr({
					en: "Earlier exercise changes to those weeks are replaced by the new split.",
					sv: "Tidigare övningsändringar i de veckorna ersätts av det nya upplägget.",
				}),
			);
		}
		changes.push({
			exerciseId: null,
			field: "days",
			before: plan.daysPerWeek,
			after: d,
			sessions: future.reduce((n, w) => n + w.sessions.length, 0),
		});
		return done();
	}

	if (payload.kind === "swap_exercise") {
		const from = known(payload.fromExerciseId, true);
		const to = known(payload.toExerciseId);
		if (!from || !to) return done();
		if (from.id === to.id)
			violations.push({
				code: "no_change",
				message: tr({
					en: "That's the same exercise.",
					sv: "Det är samma övning.",
				}),
			});
		const shared = directGroups(from).filter((g) =>
			directGroups(to).includes(g),
		);
		if (shared.length === 0)
			violations.push({
				code: "swap_group",
				message: tr({
					en: `${to.name} doesn't train the same muscle group as ${from.name}.`,
					sv: `${to.name} tränar inte samma muskelgrupp som ${from.name}.`,
				}),
				exerciseId: to.id,
			});
		// More demanding: isolation → compound, or anything → spine-loading.
		const harder = demand(to) > demand(from);
		if (harder && plan.deloadRecommended)
			violations.push({
				code: "deload_pending",
				message: tr({
					en: `A deload is recommended right now; ${to.name} is more demanding than ${from.name}, so it waits until the deload is done.`,
					sv: `En deload rekommenderas just nu; ${to.name} är tyngre än ${from.name}, så bytet får vänta tills deloaden är klar.`,
				}),
				exerciseId: to.id,
			});
		for (const f of flagsCovering(to, ctx))
			if (f.level === "red")
				violations.push({
					code: "pain_red",
					message: tr({
						en: `${to.name} trains your ${f.region}, which has an active pain flag.`,
						sv: `${to.name} belastar ${regionName(f.region)}, som har en aktiv smärtflagga.`,
					}),
					exerciseId: to.id,
				});
			else if (harder)
				violations.push({
					code: "pain_amber",
					message: tr({
						en: `${to.name} trains your ${f.region}, which has an active pain flag, and is more demanding than ${from.name}; not until it's cleared.`,
						sv: `${to.name} belastar ${regionName(f.region)}, som har en aktiv smärtflagga, och är tyngre än ${from.name}; inte förrän den är borttagen.`,
					}),
					exerciseId: to.id,
				});
			else
				warnings.push(
					tr({
						en: `${to.name} trains your ${f.region}; you mentioned pain there recently.`,
						sv: `${to.name} belastar ${regionName(f.region)}; du nämnde nyligen smärta där.`,
					}),
				);
		const res = applyToPlan(plan, payload, ctx);
		if (res.edits.length === 0)
			violations.push({
				code: "not_in_plan",
				message: tr({
					en: `${from.name} isn't in the remaining plan.`,
					sv: `${from.name} finns inte i resten av planen.`,
				}),
				exerciseId: from.id,
			});
		for (const w of res.plan.weeks)
			for (const s of w.sessions)
				if (s.exercises.filter((e) => e.exerciseId === to.id).length > 1)
					violations.push({
						code: "duplicate",
						message: tr({
							en: `${to.name} is already in ${s.title} (week ${w.week}).`,
							sv: `${to.name} finns redan i ${s.title} (vecka ${w.week}).`,
						}),
						exerciseId: to.id,
					});
		const rirRaised = res.edits.some(
			(e) => e.after.targetRir !== e.before.targetRir,
		);
		if (rirRaised)
			warnings.push(
				tr({
					en: `${to.name} keeps at least ${minRir(to)} reps in reserve.`,
					sv: `${to.name} behåller minst ${minRir(to)} reps kvar.`,
				}),
			);
		checkVolume(plan, res.plan, ctx, violations);
		changes.push({
			exerciseId: from.id,
			field: "exercise",
			before: from.name,
			after: to.name,
			sessions: res.edits.length,
		});
		return done();
	}

	// tweak_exercise
	const ex = known(payload.exerciseId, true);
	if (!ex) return done();
	const c = payload.changes;
	if (FIELDS.every((f) => c[f] === undefined))
		violations.push({
			code: "no_change",
			message: tr({
				en: "The draft changes nothing.",
				sv: "Utkastet ändrar ingenting.",
			}),
		});
	const res = applyToPlan(plan, payload, ctx);
	if (res.edits.length === 0 && res.skippedDeloadSessions === 0)
		violations.push({
			code: "not_in_plan",
			message: tr({
				en: `${ex.name} isn't in the remaining plan.`,
				sv: `${ex.name} finns inte i resten av planen.`,
			}),
			exerciseId: ex.id,
		});
	if (res.skippedDeloadSessions > 0)
		warnings.push(
			tr({
				en: `${res.skippedDeloadSessions} deload-week session${res.skippedDeloadSessions === 1 ? "" : "s"} keep${res.skippedDeloadSessions === 1 ? "s" : ""} the reduced plan.`,
				sv: `${res.skippedDeloadSessions} pass i deloadveckor behåller den lättare planen.`,
			}),
		);
	const checked = new Set<string>();
	for (const e of res.edits) {
		const key = JSON.stringify(e.after);
		if (checked.has(key)) continue;
		checked.add(key);
		checkItem(e.after, ex, ctx, violations);
	}
	const lastKg = ctx.lastTopKg(ex.id);
	const increases = res.edits.some((e) =>
		isIncrease(e.before, e.after, lastKg),
	);
	if (increases) {
		if (plan.deloadRecommended)
			violations.push({
				code: "deload_pending",
				message: tr({
					en: "A deload is recommended right now; nothing adds work until it's done.",
					sv: "En deload rekommenderas just nu; inget extra arbete läggs till förrän den är klar.",
				}),
				exerciseId: ex.id,
			});
		for (const f of flagsCovering(ex, ctx))
			violations.push({
				code: f.level === "red" ? "pain_red" : "pain_amber",
				message: tr({
					en: `${ex.name} trains your ${f.region}, which has an active pain flag; no increases there until it's cleared.`,
					sv: `${ex.name} belastar ${regionName(f.region)}, som har en aktiv smärtflagga; inga ökningar där förrän den är borttagen.`,
				}),
				exerciseId: ex.id,
			});
	}
	checkVolume(plan, res.plan, ctx, violations);
	// Extra sets are already caught above; here the harder RIR, load or reps.
	const harderRampWeek = res.plan.weeks.find(
		(w) =>
			w.phase === "ramp_in" &&
			w.sessions.some((s) =>
				res.edits.some(
					(e) =>
						e.routineId === s.routineId && isHarder(e.before, e.after, lastKg),
				),
			),
	);
	if (harderRampWeek && !violations.some((v) => v.code === "volume_ramp_in"))
		violations.push({
			code: "increase_ramp_in",
			message: tr({
				en: `${ex.name}: this is harder than planned in ramp-in week ${harderRampWeek.week}; nothing gets harder until the ramp-in is done.`,
				sv: `${ex.name}: det här är tyngre än planerat i upptrappningsvecka ${harderRampWeek.week}; inget blir tyngre förrän upptrappningen är klar.`,
			}),
			exerciseId: ex.id,
		});
	// Sessions can differ (Upper 1 at 5–8, Upper 2 at 8–12): list every distinct "before".
	for (const f of FIELDS) {
		if (c[f] === undefined) continue;
		const touched = res.edits.filter((e) => e.before[f] !== e.after[f]);
		if (touched.length === 0) continue;
		const befores = [...new Set(touched.map((e) => e.before[f]))].sort(
			(a, b) => (a ?? -1) - (b ?? -1),
		);
		changes.push({
			exerciseId: ex.id,
			field: f,
			before:
				befores.length === 1
					? befores[0]
					: befores.map((b) => (b == null ? "–" : String(b))).join(" / "),
			after: touched[0].after[f],
			sessions: touched.length,
		});
	}
	return done();
}
