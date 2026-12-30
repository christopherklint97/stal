// Persists a generated programme: one routine per planned session (week × day), so
// planned-vs-actual is a join from session.routine_id. Loads are not stored: they are
// prescribed at session start from logged history (src/engine/progression.ts), falling back to
// the setup baselines. The plan is completion-based: the next session is the first one not done,
// so a missed day shifts the plan instead of skipping work.
import { isDeepStrictEqual } from "node:util";
import { asc, eq, gte, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	exercises,
	mesocycles,
	programmes,
	routineExercises,
	routines,
	sessions,
} from "#/db/schema/index.ts";
import {
	comebackEndTargets,
	DEFAULT_BLOCK_WEEKS,
	generateBlock,
	nextTargets,
	type Targets,
} from "#/engine/block.ts";
import {
	buildWeek,
	clampDays,
	comebackSpecs,
	type Group,
	generateComeback,
	MAIN_LIFT_EXERCISE,
	MAIN_LIFTS,
	type Phase,
	type PlannedWeek,
	plannedRest,
	type WeekSpec,
} from "#/engine/comeback.ts";
import { workoutMs } from "#/engine/duration.ts";
import type { SignalCode } from "#/engine/fatigue.ts";
import {
	defaultLiftWeekdays,
	fitWeekdays,
	liftWeek,
	moveLiftDay,
	plannedDays,
	validWeekdays,
} from "#/engine/lift-week.ts";
import { dayOf, isoOf, localDay, weekday, weekOf } from "#/engine/run/days.ts";
import type { GymSettings } from "#/engine/settings.ts";
import { plannedDone } from "#/engine/stats.ts";
import type { GroupSignals, VolumeChange } from "#/engine/volume.ts";
import type {
	ProgrammeDto,
	ProgrammeWeekMeta,
	RoutineDto,
	WeekProgress,
} from "#/lib/api-types.ts";
import { extraOf } from "#/lib/extra.ts";
import { mine, mineAnd, owned, uid } from "./context.ts";
import { HttpError } from "./http.ts";
import { workIn } from "./records.ts";
import { loadRoutines } from "./routines.ts";
import { userTz } from "./run/runs.ts";
import { getSettings, saveSettings } from "./settings.ts";

const DAY = 86_400_000;

const baseline = z.object({
	weightKg: z.number().positive().max(500),
	reps: z.number().int().min(1).max(20),
	rpe: z.number().min(5).max(10).nullable().default(null),
});

export const comebackInput = z.object({
	daysPerWeek: z.number().int().min(3).max(6),
	rampWeeks: z.union([z.literal(2), z.literal(3)]),
	monthsOff: z.number().min(0).max(120),
	startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	baselines: z.object(
		Object.fromEntries(MAIN_LIFTS.map((l) => [l, baseline.optional()])),
	),
});

export type Config = {
	input: z.infer<typeof comebackInput>;
	weeks: ProgrammeWeekMeta[];
	baselineE1rm: Record<string, number>;
	/** Week specs once the programme has grown past the comeback (blocks, day changes). */
	specs?: WeekSpec[];
	/** The latest block's weekly direct-set targets. */
	targets?: Targets;
	blocks?: { mesocycle: number; firstWeek: number; changes: VolumeChange[] }[];
	reactiveDeloads?: { week: number; at: number; signals: SignalCode[] }[];
	deloadDismissedAt?: number;
	/** Lifting weekdays (Mon = 0) he set; none = the run plan's, or the default for his days. */
	liftWeekdays?: number[];
	/**
	 * One week's lifting weekdays after a move "this week only", by the week's Monday. Past weeks
	 * keep theirs: the statistics count what was planned then.
	 */
	weekLiftWeekdays?: Record<string, number[]>;
	/**
	 * The standing lifting weekdays he had before each change, oldest first: weeks that start
	 * before the Monday `before` (and not before an earlier entry's) had `days`.
	 */
	pastLiftWeekdays?: { before: string; days: number[] }[];
	/**
	 * Extra workouts he added on top of the plan (this week's): one of the programme's
	 * sessions by its place in the week (`slot`, the routine's day), on a date.
	 */
	extras?: Extra[];
};

export type Extra = { id: string; date: string; slot: number; name: string };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** All week specs of a programme (the comeback's are derived from its input). */
export function programmeSpecs(config: Config): WeekSpec[] {
	return config.specs ?? comebackSpecs(config.input.rampWeeks);
}

const metaOf = (w: {
	week: number;
	phase: ProgrammeWeekMeta["phase"];
	loadMultiplier: number;
}): ProgrammeWeekMeta => ({
	week: w.week,
	phase: w.phase,
	loadMultiplier: w.loadMultiplier,
});

/** Insert the routines of planned weeks. */
function insertWeeks(
	tx: Tx,
	programmeId: string,
	weeks: readonly PlannedWeek[],
	mesoId: (idx: number) => string,
): void {
	const userId = uid();
	for (const w of weeks)
		for (const s of w.sessions) {
			const rid = crypto.randomUUID();
			tx.insert(routines)
				.values({
					userId,
					id: rid,
					name: s.title,
					programmeId,
					mesocycleId: mesoId(w.mesocycle),
					week: w.week,
					day: s.day,
					position: s.day,
				})
				.run();
			s.exercises.forEach((e, position) => {
				tx.insert(routineExercises)
					.values({
						userId,
						id: crypto.randomUUID(),
						routineId: rid,
						exerciseId: e.exerciseId,
						position,
						supersetGroup: e.supersetGroup,
						sets: e.sets,
						repMin: e.repMin,
						repMax: e.repMax,
						targetRir: e.targetRir,
						targetLoadKg: null,
						restSeconds: e.restSeconds,
						warmup: e.warmup,
						role: e.role,
					})
					.run();
			});
		}
}

export function createProgramme(input: z.infer<typeof comebackInput>): string {
	const plan = generateComeback(input, getSettings());
	const id = crypto.randomUUID();
	const baselineE1rm: Record<string, number> = {};
	for (const lift of MAIN_LIFTS) {
		const v = plan.startE1rm[lift];
		if (v != null) baselineE1rm[MAIN_LIFT_EXERCISE[lift]] = v;
	}
	// His own lifting days carry over to the new programme, fitted to its days a week.
	const prev = activeRow();
	const own =
		prev &&
		validWeekdays((prev.config as Config).liftWeekdays, prev.daysPerWeek);
	const config: Config = {
		input,
		weeks: plan.weeks.map(metaOf),
		baselineE1rm,
		...(own ? { liftWeekdays: fitWeekdays(own, plan.daysPerWeek) } : {}),
	};
	const userId = uid();
	db.transaction((tx) => {
		tx.update(programmes)
			.set({ status: "archived", updatedAt: Date.now() })
			.where(mineAnd(programmes, eq(programmes.status, "active")))
			.run();
		tx.insert(programmes)
			.values({
				userId,
				id,
				name: plan.name,
				kind: "comeback",
				daysPerWeek: plan.daysPerWeek,
				startDate: input.startDate,
				config,
				rationale: plan.rationale,
			})
			.run();
		const mesoIds = plan.mesocycles.map((m) => {
			const mid = crypto.randomUUID();
			tx.insert(mesocycles)
				.values({
					userId,
					id: mid,
					programmeId: id,
					idx: m.idx,
					phase: m.phase,
					startWeek: m.startWeek,
					weeks: m.weeks,
					rules: m.rules,
				})
				.run();
			return mid;
		});
		insertWeeks(tx, id, plan.weeks, (i) => mesoIds[i]);
	});
	return id;
}

export function archiveProgramme(id: string): void {
	const res = db
		.update(programmes)
		.set({ status: "archived", updatedAt: Date.now() })
		.where(owned(programmes, id))
		.returning({ id: programmes.id })
		.all();
	if (res.length === 0) throw new HttpError(404, "not found");
}

function activeRow() {
	return db
		.select()
		.from(programmes)
		.where(mineAnd(programmes, eq(programmes.status, "active")))
		.get();
}

export function activeConfig(): Config | null {
	return (activeRow()?.config as Config | undefined) ?? null;
}

function saveConfig(
	tx: Tx | typeof db,
	id: string,
	config: Config,
	extra: { daysPerWeek?: number } = {},
) {
	tx.update(programmes)
		.set({ config, updatedAt: Date.now(), ...extra })
		.where(owned(programmes, id))
		.run();
}

type Row = NonNullable<ReturnType<typeof activeRow>>;

/**
 * His standing lifting weekdays: his own, else the default for his days a week. The programme
 * owns them; the run plan schedules around them and only keeps days of its own without one.
 */
function standingWeekdays(p: Row): { weekdays: number[]; fixed: boolean } {
	const own = validWeekdays((p.config as Config).liftWeekdays, p.daysPerWeek);
	return own
		? { weekdays: own, fixed: true }
		: { weekdays: defaultLiftWeekdays(p.daysPerWeek), fixed: false };
}

/**
 * A one-off pattern for one week. It may hold another count than his days a week: the week a
 * days-a-week change was made in keeps the days it was planned with.
 */
const weekOverride = (p: Row, week: number) => {
	const days = (p.config as Config).weekLiftWeekdays?.[isoOf(week)];
	return validWeekdays(days, days?.length ?? 0);
};

/** The standing weekdays that held in a week: today's, unless he changed them since. */
const standingIn = (p: Row, week: number): number[] =>
	(p.config as Config).pastLiftWeekdays?.find((x) => week < dayOf(x.before))
		?.days ?? standingWeekdays(p).weekdays;

/** The lifting weekdays of a week, past or coming, for everything that asks. */
const weekdaysIn = (p: Row, week: number): number[] =>
	weekOverride(p, week) ?? standingIn(p, week);

/** The record of his standing days, before a change that holds from the Monday `from` on. */
function rememberedDays(p: Row, from: number): Config["pastLiftWeekdays"] {
	const before = isoOf(from);
	// A change from an earlier week on replaces one that was to start later.
	const past = ((p.config as Config).pastLiftWeekdays ?? []).filter(
		(x) => x.before <= before,
	);
	return past.some((x) => x.before === before)
		? past
		: [...past, { before, days: standingIn(p, from - 7) }];
}

/**
 * The lifting weekdays (Mon = 0) of the week starting on `week`, for Today and the run
 * scheduler alike. Null without a programme.
 */
export function liftWeekdaysFor(week: number): number[] | null {
	const p = activeRow();
	return p ? weekdaysIn(p, week) : null;
}

export const moveDayInput = z.object({
	from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	/** Every week from now on, or this week only. */
	every: z.boolean(),
	/** The hard clashes he confirmed (their signatures from the held reply). */
	confirm: z.array(z.string().max(100)).max(50).optional(),
});

/**
 * Move this week's lifting session from one day to a free day (today on). "Every week" makes
 * the new days his standing pattern; otherwise only this week changes.
 */
export function moveLiftingDay(
	input: z.infer<typeof moveDayInput>,
	now = Date.now(),
): void {
	const p = activeRow();
	if (!p) throw new HttpError(409, "no programme");
	const tz = userTz();
	const today = localDay(now, tz);
	const week = weekOf(today);
	const from = dayOf(input.from);
	const to = dayOf(input.to);
	if (to < today || to >= week + 7 || from < week || from >= week + 7)
		throw new HttpError(400, "move within this week, to today or later");
	const done = db
		.select({
			id: sessions.id,
			title: sessions.title,
			at: sessions.startedAt,
			tz: sessions.tz,
			planItem: sessions.planItem,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				gte(sessions.startedAt, (week - 1) * DAY),
			),
		)
		.all()
		.map((x) => ({
			id: x.id,
			title: x.title,
			day: localDay(x.at, x.tz || tz),
			extra: extraOf(x.planItem) != null,
		}));
	// An extra workout done on a day doesn't take it: the planned session can still go there.
	const trained = new Set(done.filter((x) => !x.extra).map((x) => x.day));
	if (trained.has(from) || trained.has(to))
		throw new HttpError(409, "that day already has a session done");
	const standing = standingWeekdays(p).weekdays;
	const override = weekOverride(p, week);
	if (from < today) {
		// A session missed earlier this week (a lifting day that passed without one and wasn't
		// made up by another workout) can still go on a free day from today on: this week only,
		// so his usual days stay, and the day it left is no longer missed.
		if (input.every)
			throw new HttpError(400, "a missed session moves for this week only");
		const days = override ?? standing;
		const status = liftWeek({
			today,
			startDay: dayOf(p.startDate),
			weekdaysFor: (w) => (w === week ? days : standing),
			done,
			next: [],
		}).days[from - week].status;
		if (status !== "missed")
			throw new HttpError(400, "only a missed session moves from a past day");
	}
	const moved = moveLiftDay(override ?? standing, from, to);
	if (!moved)
		throw new HttpError(400, "move a lifting day to a day without lifting");
	const config = p.config as Config;
	const weeks = { ...config.weekLiftWeekdays };
	if (!input.every) {
		saveConfig(db, p.id, {
			...config,
			weekLiftWeekdays: { ...weeks, [isoOf(week)]: moved },
		});
		return;
	}
	// Every week: the move is made on his standing days, so this week's one-off move isn't
	// baked in; it stays on top for this week.
	const every = moveLiftDay(standing, from, to);
	if (!every)
		throw new HttpError(
			400,
			standing.includes(weekday(to))
				? "that day is already a lifting day in his usual week"
				: "that day is only moved this week; move it for this week only",
		);
	delete weeks[isoOf(week)];
	if (override && !sameDays(moved, every)) weeks[isoOf(week)] = moved;
	saveConfig(db, p.id, {
		...config,
		liftWeekdays: every,
		weekLiftWeekdays: weeks,
		pastLiftWeekdays: rememberedDays(p, week),
	});
}

const sameDays = (a: readonly number[], b: readonly number[]) =>
	a.length === b.length && a.every((d, i) => d === b[i]);

/** Finished sessions of the last two weeks, for Today's week strip and "done today". */
function recentSessions(now: number, tz: string): ProgrammeDto["recent"] {
	const rows = db
		.select({
			id: sessions.id,
			title: sessions.title,
			startedAt: sessions.startedAt,
			endedAt: sessions.endedAt,
			tz: sessions.tz,
			planItem: sessions.planItem,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				gte(sessions.startedAt, now - 15 * DAY),
			),
		)
		.all();
	const work = workIn(rows.map((r) => r.id));
	return rows
		.sort((a, b) => a.startedAt - b.startedAt)
		.map((r) => ({
			id: r.id,
			title: r.title,
			date: isoOf(localDay(r.startedAt, r.tz || tz)),
			minutes: Math.round(
				workoutMs({ ...r, lastSetAt: work.get(r.id)?.lastSetAt ?? null }) /
					60_000,
			),
			sets: work.get(r.id)?.sets ?? 0,
			exercises: work.get(r.id)?.exercises.size ?? 0,
			...(extraOf(r.planItem) != null ? { extra: true } : {}),
		}));
}

export type CalendarWeek = {
	/** Lifting days of the week's schedule up to today, from the programme's start on. */
	planned: number;
	/** The plan's workouts done in the week up to today, whichever days they fell on. */
	done: number;
	/** Workouts besides those: his own, extras on top of the plan, empty ones. */
	other: number;
	/** Working sets done in all of them. */
	setsDone: number;
	/**
	 * What those workouts planned (a programme session's sets, else what was done), and the
	 * sets of the planned workouts that weren't done.
	 */
	setsPlanned: number;
	/** The weekly targets the week's workouts were planned with (direct sets per group). */
	targets: Record<string, number> | null;
	/** The programme week most of the calendar week after it holds; null when the plan ends. */
	next: { week: number; phase: ProgrammeWeekMeta["phase"] } | null;
};

/**
 * One calendar week (Mon–Sun, starting on day `week`) of the active programme, up to now:
 * the weekly review and the coach count sessions here, not by programme week.
 */
export function calendarWeek(
	programme: ProgrammeDto,
	week: number,
	now = Date.now(),
): CalendarWeek {
	const tz = userTz();
	const today = localDay(now, tz);
	const rows = db
		.select({
			id: sessions.id,
			routineId: sessions.routineId,
			startedAt: sessions.startedAt,
			tz: sessions.tz,
			planItem: sessions.planItem,
		})
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				gte(sessions.startedAt, (week - 1) * DAY),
				lt(sessions.startedAt, (week + 8) * DAY),
			),
		)
		.all()
		.map((r) => ({ ...r, day: localDay(r.startedAt, r.tz || tz) }))
		.filter((r) => r.day >= week && r.day < week + 7 && r.day <= today);
	const work = workIn(rows.map((r) => r.id));
	const setsIn = (id: string) => work.get(id)?.sets ?? 0;
	const plan = programmeHistory(tz);
	const done = plan.doneOf(rows.map((r) => ({ ...r, sets: setsIn(r.id) })));
	const routine = new Map(programme.sessions.map((r) => [r.id, r]));
	const setsOf = (r: ProgrammeDto["sessions"][number]) =>
		r.exercises.reduce((m, e) => m + e.sets, 0);
	let setsDone = 0;
	let setsPlanned = 0;
	for (const r of rows) {
		const n = setsIn(r.id);
		const session = r.routineId ? routine.get(r.routineId) : undefined;
		setsDone += n;
		setsPlanned += session ? setsOf(session) : n;
	}
	const planned = plan.plannedIn(week, today) ?? 0;
	// A missed workout is still next in the programme, so its sets are the plan's next ones.
	const open = programme.sessions.filter((s) => !s.doneSessionId);
	for (const r of open.slice(0, Math.max(0, planned - done)))
		setsPlanned += setsOf(r);
	// The week after starts with what this week's lifting days still to come leave.
	const daysLeft = (plan.plannedIn(week, week + 6) ?? 0) - planned;
	const after = open.slice(daysLeft, daysLeft + programme.daysPerWeek);
	const holds = (w: number) => after.filter((s) => s.week === w).length;
	const next = programme.weeks
		.filter((w) => holds(w.week) > 0)
		.sort((a, b) => holds(b.week) - holds(a.week) || b.week - a.week)[0];
	return {
		planned,
		done,
		other: rows.length - done,
		setsDone,
		setsPlanned,
		targets:
			(weekPlan(rows, plan).info?.targets as Record<string, number>) ??
			programme.targets,
		next: next ? { week: next.week, phase: next.phase } : null,
	};
}

/** What the plan said about past weeks, over every programme he has had. */
export type ProgrammeHistory = {
	/** The programme week a session was started from; null for a workout of his own. */
	planOf: (s: {
		routineId: string | null;
		startedAt: number;
	}) => PlannedWeekInfo | null;
	/** How many of these workouts were the plan's own (src/engine/stats.ts plannedDone). */
	doneOf: (
		workouts: readonly {
			routineId: string | null;
			startedAt: number;
			planItem: string | null;
			/** Working sets done. */
			sets: number;
		}[],
	) => number;
	/**
	 * Lifting days planned in a calendar week up to day `to`, over the programmes running then,
	 * on the weekdays that held that week; null when none was running. The one answer to "what
	 * was planned", for the weekly review, the coach and the statistics.
	 */
	plannedIn: (week: number, to: number) => number | null;
};

export type PlannedWeekInfo = {
	programmeId: string;
	week: number;
	phase: ProgrammeWeekMeta["phase"];
	targets: Targets | null;
};

/**
 * The programme week most of these workouts came from, for the targets of a calendar week (the
 * two don't line up once a session shifts), and whether the week was planned light: at least
 * half its workouts in the ramp-in or a deload.
 */
export function weekPlan(
	list: readonly { routineId: string | null; startedAt: number }[],
	plan: ProgrammeHistory,
): { info: PlannedWeekInfo | null; light: Exclude<Phase, "build"> | null } {
	const infos = list.flatMap((w) => plan.planOf(w) ?? []);
	const key = (i: PlannedWeekInfo) => `${i.programmeId}:${i.week}`;
	const votes = new Map<string, number>();
	for (const i of infos) votes.set(key(i), (votes.get(key(i)) ?? 0) + 1);
	let info: PlannedWeekInfo | null = null;
	// The later programme week wins a tie.
	for (const i of infos)
		if (!info || (votes.get(key(i)) ?? 0) >= (votes.get(key(info)) ?? 0))
			info = i;
	const light = infos.filter((i) => i.phase !== "build");
	const deloads = light.filter((i) => i.phase === "deload").length;
	return {
		info,
		light:
			light.length > 0 && light.length * 2 >= list.length
				? deloads * 2 > light.length
					? "deload"
					: "ramp_in"
				: null,
	};
}

export function programmeHistory(tz = userTz()): ProgrammeHistory {
	const rows = db
		.select()
		.from(programmes)
		.where(mine(programmes))
		.orderBy(asc(programmes.createdAt))
		.all();
	const plans = rows.map((p, i) => {
		const config = p.config as Config;
		return {
			row: p,
			phases: new Map(config.weeks.map((w) => [w.week, w.phase])),
			targets: new Map(
				programmeSpecs(config).map((w) => [w.week, w.targets as Targets]),
			),
			deloads: new Map(
				(config.reactiveDeloads ?? []).map((d) => [d.week, d.at]),
			),
			start: dayOf(p.startDate),
			// Archiving is an archived programme's last change: its days end there, or where a
			// later programme started if that was put further back, so no day is planned twice.
			end: Math.min(
				p.status === "active" ? Infinity : localDay(p.updatedAt, tz),
				...rows.slice(i + 1).map((next) => dayOf(next.startDate)),
			),
		};
	});
	const byId = new Map(plans.map((p) => [p.row.id, p]));
	const planned = db
		.select({
			id: routines.id,
			programmeId: routines.programmeId,
			week: routines.week,
		})
		.from(routines)
		.where(mineAnd(routines, isNotNull(routines.programmeId)))
		.all();
	const weekOfRoutine = new Map(planned.map((r) => [r.id, r]));
	const planOf: ProgrammeHistory["planOf"] = (s) => {
		const r = s.routineId ? weekOfRoutine.get(s.routineId) : undefined;
		const p = r?.programmeId ? byId.get(r.programmeId) : undefined;
		if (!p || r?.week == null) return null;
		const phase = p.phases.get(r.week);
		if (!phase) return null;
		const deloadAt = p.deloads.get(r.week);
		return {
			programmeId: p.row.id,
			week: r.week,
			phase: deloadAt != null && s.startedAt >= deloadAt ? "deload" : phase,
			targets: p.targets.get(r.week) ?? null,
		};
	};
	return {
		planOf,
		doneOf: (workouts) =>
			plannedDone(
				workouts.map((w) => ({
					session: planOf(w) ? w.routineId : null,
					extra: extraOf(w.planItem) != null,
					sets: w.sets,
				})),
			),
		plannedIn: (week, to) => {
			let planned: number | null = null;
			for (const p of plans) {
				// The day it was archived belongs to the programme that took over.
				const last = Math.min(to, week + 6, p.end - 1);
				if (p.start > last || p.end <= week) continue;
				planned =
					(planned ?? 0) +
					plannedDays({
						week,
						today: last,
						startDay: p.start,
						weekdays: weekdaysIn(p.row, week),
					});
			}
			return planned;
		},
	};
}

/** Monday-based nominal date offset of a planned session, in days from the start. */
function nominalDay(week: number, day: number, days: number): number {
	return (week - 1) * 7 + Math.floor(((day - 1) * 7) / days);
}

/**
 * Programme routines with each item's rest for its week's phase (src/engine/comeback.ts
 * plannedRest), so Today and the programme page show what a workout started from them will use.
 */
function withPhaseRests(
	routines: RoutineDto[],
	weeks: readonly ProgrammeWeekMeta[],
	settings: GymSettings,
	before?: GymSettings,
): RoutineDto[] {
	const phase = new Map(weeks.map((w) => [w.week, w.phase]));
	const mechanic = new Map(
		db
			.select({ id: exercises.id, mechanic: exercises.mechanic })
			.from(exercises)
			.where(
				inArray(exercises.id, [
					...new Set(
						routines.flatMap((r) => r.exercises.map((e) => e.exerciseId)),
					),
				]),
			)
			.all()
			.map((e) => [e.id, e.mechanic]),
	);
	return routines.map((r) => ({
		...r,
		exercises: r.exercises.map((e) => ({
			...e,
			restSeconds: plannedRest(
				e,
				phase.get(r.week ?? 0) ?? null,
				settings,
				mechanic.get(e.exerciseId),
				before,
			),
		})),
	}));
}

/**
 * Save the gym settings. Rests in the active programme that came from the old settings follow
 * the new ones; without this they would look set by hand from then on (plannedRest).
 */
export function saveGymSettings(input: unknown): GymSettings {
	return db.transaction((tx) => {
		const before = getSettings();
		const after = saveSettings(input);
		const p = activeRow();
		if (!p || isDeepStrictEqual(before.rest, after.rest)) return after;
		const { weeks } = p.config as Config;
		const stored = loadRoutines({ programmeId: p.id });
		const was = new Map(
			stored.flatMap((r) => r.exercises.map((e) => [e.id, e.restSeconds])),
		);
		for (const r of withPhaseRests(stored, weeks, after, before))
			for (const e of r.exercises)
				if (e.restSeconds !== was.get(e.id))
					tx.update(routineExercises)
						.set({ restSeconds: e.restSeconds })
						.where(mineAnd(routineExercises, eq(routineExercises.id, e.id)))
						.run();
		return after;
	});
}

export function activeProgramme(
	now = Date.now(),
	/** Workouts started later don't count as done yet. */
	until = Number.MAX_SAFE_INTEGER,
): ProgrammeDto | null {
	const p = activeRow();
	if (!p) return null;
	const config = p.config as Config;
	const planned = withPhaseRests(
		loadRoutines({ programmeId: p.id }),
		config.weeks,
		getSettings(),
	);
	const done = new Map<string, { id: string; startedAt: number; tz: string }>();
	/** Extra workouts done, by the extra's id. */
	const extrasDone = new Map<string, string>();
	if (planned.length > 0)
		for (const s of db
			.select({
				id: sessions.id,
				routineId: sessions.routineId,
				startedAt: sessions.startedAt,
				tz: sessions.tz,
				planItem: sessions.planItem,
			})
			.from(sessions)
			.where(
				mineAnd(
					sessions,
					inArray(
						sessions.routineId,
						planned.map((r) => r.id),
					),
					isNotNull(sessions.endedAt),
					isNull(sessions.deletedAt),
					lte(sessions.startedAt, until),
				),
			)
			.all()) {
			// An extra workout is on top of the plan: it never takes a planned session's turn.
			const extra = extraOf(s.planItem);
			if (extra != null) extrasDone.set(extra, s.id);
			else if (s.routineId) done.set(s.routineId, s);
		}

	// Planned vs actual: sessions and working sets per week.
	const work = workIn([...done.values()].map((d) => d.id));
	const progress: WeekProgress[] = config.weeks.map((w) => {
		const rs = planned.filter((r) => r.week === w.week);
		return {
			week: w.week,
			plannedSessions: rs.length,
			doneSessions: rs.filter((r) => done.has(r.id)).length,
			plannedSets: rs.reduce(
				(n, r) => n + r.exercises.reduce((m, e) => m + e.sets, 0),
				0,
			),
			doneSets: rs.reduce((n, r) => {
				const d = done.get(r.id);
				return n + (d ? (work.get(d.id)?.sets ?? 0) : 0);
			}, 0),
		};
	});

	const next = planned
		.filter((r) => !done.has(r.id))
		.sort(
			(a, b) => (a.week ?? 0) - (b.week ?? 0) || (a.day ?? 0) - (b.day ?? 0),
		)[0];
	const currentWeek = next?.week ?? null;
	const tz = userTz();
	const week = weekOf(localDay(now, tz));
	const start = Date.parse(`${p.startDate}T00:00:00Z`);
	const shiftDays =
		next && Number.isFinite(start)
			? Math.max(
					0,
					Math.floor((now - start) / DAY) -
						nominalDay(next.week ?? 1, next.day ?? 1, p.daysPerWeek),
				)
			: 0;
	const spec = programmeSpecs(config).find((s) => s.week === currentWeek);
	const lastWeek = config.weeks.at(-1)?.week ?? 0;
	return {
		id: p.id,
		name: p.name,
		daysPerWeek: p.daysPerWeek,
		startDate: p.startDate,
		weeks: config.weeks.map((w) => ({
			...w,
			reactiveDeload:
				config.reactiveDeloads?.some((d) => d.week === w.week) || undefined,
		})),
		baselineE1rm: config.baselineE1rm,
		rationale: p.rationale,
		currentWeek,
		shiftDays,
		targets: spec ? (spec.targets as Record<string, number>) : null,
		progress,
		// The next block can be generated once the last week (the deload) is under way.
		blockAvailable: currentWeek == null || currentWeek >= lastWeek,
		sessions: planned.map((r) => {
			const d = done.get(r.id);
			return {
				...r,
				week: r.week as number,
				day: r.day as number,
				doneSessionId: d?.id ?? null,
				doneOn: d ? isoOf(localDay(d.startedAt, d.tz || tz)) : null,
			};
		}),
		schedule: {
			...standingWeekdays(p),
			weeks: Object.fromEntries(
				[week, week + 7].flatMap((w) => {
					const o = weekOverride(p, w);
					return o ? [[isoOf(w), o]] : [];
				}),
			),
		},
		recent: recentSessions(now, tz),
		extras: extrasOf(config, planned, currentWeek, week, extrasDone),
	};
}

/**
 * This week's extra workouts, each started from the current programme week's session in its
 * slot (so its phase and loads are the week's), done or not.
 */
function extrasOf(
	config: Config,
	planned: readonly RoutineDto[],
	currentWeek: number | null,
	week: number,
	done: ReadonlyMap<string, string>,
): NonNullable<ProgrammeDto["extras"]> {
	const last = config.weeks.at(-1)?.week ?? 1;
	return (config.extras ?? [])
		.filter((x) => dayOf(x.date) >= week && dayOf(x.date) < week + 7)
		.map((x) => {
			const r = routineFor(planned, currentWeek ?? last, x.slot);
			return {
				id: x.id,
				date: x.date,
				slot: x.slot,
				name: r?.name ?? x.name,
				routineId: r?.id ?? null,
				doneSessionId: done.get(x.id) ?? null,
			};
		})
		.sort((a, b) => a.date.localeCompare(b.date));
}

/** The programme week's session in a slot (its day within the week), else the nearest week's. */
function routineFor(
	planned: readonly RoutineDto[],
	week: number,
	slot: number,
): RoutineDto | undefined {
	const inSlot = planned.filter((r) => r.day === slot);
	return (
		inSlot.find((r) => r.week === week) ??
		inSlot
			.filter((r) => (r.week ?? 0) < week)
			.sort((a, b) => (b.week ?? 0) - (a.week ?? 0))[0] ??
		inSlot[0]
	);
}

export const extraInput = z.object({
	date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	/** The programme session's place in the week (its day: 1 = the week's first session). */
	slot: z.number().int().min(1).max(7),
	/** The hard clashes he confirmed (their signatures from the held reply). */
	confirm: z.array(z.string().max(100)).max(50).optional(),
});

/**
 * Add an extra workout on top of the plan, today or later this week: one of the programme
 * week's sessions again, at most one a day. It doesn't shift or use up the next planned session.
 */
export function addExtra(
	input: z.infer<typeof extraInput>,
	now = Date.now(),
): Extra {
	const p = activeRow();
	const dto = activeProgramme(now);
	if (!p || !dto) throw new HttpError(409, "no programme");
	const today = localDay(now, userTz());
	const week = weekOf(today);
	const day = dayOf(input.date);
	if (day < today || day >= week + 7)
		throw new HttpError(400, "add it to today or a later day this week");
	const r = routineFor(
		dto.sessions,
		dto.currentWeek ?? dto.weeks.at(-1)?.week ?? 1,
		input.slot,
	);
	if (!r) throw new HttpError(400, "no such session in the programme");
	const config = p.config as Config;
	// Only this week's are kept; a past week's are history (their sessions stay logged).
	const kept = (config.extras ?? []).filter((x) => dayOf(x.date) >= week);
	if (kept.some((x) => x.date === input.date))
		throw new HttpError(409, "that day already has an extra workout");
	const extra: Extra = {
		id: crypto.randomUUID().replaceAll("-", "").slice(0, 12),
		date: input.date,
		slot: input.slot,
		name: r.name,
	};
	saveConfig(db, p.id, { ...config, extras: [...kept, extra] });
	return extra;
}

/** Take back an extra workout that isn't done. */
export function removeExtra(id: string, now = Date.now()): void {
	const p = activeRow();
	if (!p) throw new HttpError(409, "no programme");
	const config = p.config as Config;
	const extras = config.extras ?? [];
	if (!extras.some((x) => x.id === id)) throw new HttpError(404, "not found");
	if (activeProgramme(now)?.extras?.find((x) => x.id === id)?.doneSessionId)
		throw new HttpError(409, "that extra workout is done");
	saveConfig(db, p.id, {
		...config,
		extras: extras.filter((x) => x.id !== id),
	});
}

/** Turn the current week into a reactive deload (prescriptions halve the sets). */
export function applyReactiveDeload(
	signals: SignalCode[],
	now = Date.now(),
): void {
	const p = activeRow();
	const dto = activeProgramme(now);
	if (!p || !dto || dto.currentWeek == null)
		throw new HttpError(409, "no current week");
	const config = p.config as Config;
	const meta = config.weeks.find((w) => w.week === dto.currentWeek);
	if (
		meta?.phase === "deload" ||
		config.reactiveDeloads?.some((d) => d.week === dto.currentWeek)
	)
		throw new HttpError(409, "already a deload week");
	saveConfig(db, p.id, {
		...config,
		reactiveDeloads: [
			...(config.reactiveDeloads ?? []),
			{ week: dto.currentWeek, at: now, signals },
		],
	});
}

/** Hide the deload recommendation for a week. */
export function dismissDeload(now = Date.now()): void {
	const p = activeRow();
	if (!p) throw new HttpError(404, "no programme");
	saveConfig(db, p.id, { ...(p.config as Config), deloadDismissedAt: now });
}

/** Append the next 4–6 week block, its targets moved by last block's signals. */
export function startNextBlock(
	weeks: number,
	signals: Partial<Record<Group, GroupSignals>>,
): { firstWeek: number; changes: VolumeChange[] } {
	const p = activeRow();
	const dto = activeProgramme();
	if (!p || !dto) throw new HttpError(404, "no programme");
	if (!dto.blockAvailable)
		throw new HttpError(409, "finish the current block first");
	const config = p.config as Config;
	const specs = programmeSpecs(config);
	const lastWeek = config.weeks.at(-1)?.week ?? 0;
	const mesocycle = Math.max(...specs.map((s) => s.mesocycle)) + 1;
	const { targets, changes } = nextTargets(
		config.targets ?? comebackEndTargets(),
		signals,
	);
	const days = clampDays(p.daysPerWeek);
	const block = generateBlock({
		days,
		firstWeek: lastWeek + 1,
		mesocycle,
		weeks: weeks || DEFAULT_BLOCK_WEEKS,
		targets,
		settings: getSettings(),
	});
	db.transaction((tx) => {
		const mid = crypto.randomUUID();
		tx.insert(mesocycles)
			.values({
				userId: uid(),
				id: mid,
				programmeId: p.id,
				idx: mesocycle,
				phase: "build",
				startWeek: lastWeek + 1,
				weeks: block.specs.length,
				rules: { targets, changes },
			})
			.run();
		insertWeeks(tx, p.id, block.weeks, () => mid);
		saveConfig(tx, p.id, {
			...config,
			specs: [...specs, ...block.specs],
			weeks: [...config.weeks, ...block.weeks.map(metaOf)],
			targets,
			blocks: [
				...(config.blocks ?? []),
				{ mesocycle, firstWeek: lastWeek + 1, changes },
			],
		});
	});
	return { firstWeek: lastWeek + 1, changes };
}

/**
 * Change days per week from next week on: the remaining weeks are rebuilt from their specs with
 * the new template, so deloads stay where they were. This week stays as planned.
 */
export function changeDaysPerWeek(days: number): void {
	const p = activeRow();
	const dto = activeProgramme();
	if (!p || !dto || dto.currentWeek == null)
		throw new HttpError(409, "no current week");
	const config = p.config as Config;
	const specs = programmeSpecs(config);
	const from = dto.currentWeek + 1;
	const d = clampDays(days);
	const rebuilt = specs
		.filter((s) => s.week >= from)
		.map((s) => buildWeek(d, s, {}, getSettings()));
	const metas = db
		.select({ id: mesocycles.id, idx: mesocycles.idx })
		.from(mesocycles)
		.where(mineAnd(mesocycles, eq(mesocycles.programmeId, p.id)))
		.all();
	const mesoId = (idx: number) =>
		metas.find((m) => m.idx === idx)?.id ?? metas[0].id;
	const own = validWeekdays(config.liftWeekdays, p.daysPerWeek);
	const week = weekOf(localDay(Date.now(), userTz()));
	const stale = dto.sessions
		.filter((s) => s.week >= from && !s.doneSessionId)
		.map((s) => s.id);
	db.transaction((tx) => {
		if (stale.length)
			tx.update(routines)
				.set({ archivedAt: Date.now() })
				.where(mineAnd(routines, inArray(routines.id, stale)))
				.run();
		insertWeeks(tx, p.id, rebuilt, mesoId);
		saveConfig(
			tx,
			p.id,
			{
				...config,
				specs,
				input: { ...config.input, daysPerWeek: d },
				// His days fitted to the new count (never a silent fall back to the default),
				// and this week keeps the days it was planned with.
				liftWeekdays: own ? fitWeekdays(own, d) : undefined,
				weekLiftWeekdays: {
					...config.weekLiftWeekdays,
					[isoOf(week)]: weekdaysIn(p, week),
				},
				pastLiftWeekdays: rememberedDays(p, week + 7),
			},
			{ daysPerWeek: d },
		);
	});
}
