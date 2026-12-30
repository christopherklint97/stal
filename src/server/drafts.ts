// Plan drafts: proposed by the coach (or by a plateau fix), validated by the engine, applied or
// rejected by the user. Nothing here runs without the user pressing Apply, and Apply validates
// again against the plan as it is at that moment, then writes the plan and marks the draft
// applied in one transaction.
import {
	and,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	sql,
} from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	coachDrafts,
	routineExercises,
	routines,
	setLogs,
} from "#/db/schema/index.ts";
import { type Role, swappedRest } from "#/engine/comeback.ts";
import { isHealthDraft } from "#/engine/health/drafts.ts";
import { ACTIVITY_KINDS } from "#/engine/health/week.ts";
import { working } from "#/engine/progression.ts";
import { GOAL_ORDER, type Goal } from "#/engine/run/plan.ts";
import { runnerAdditions } from "#/engine/run/strength.ts";
import {
	applyToPlan,
	type DoneSets,
	type DraftPayload,
	type PlanSnapshot,
	type ValidateCtx,
	type Validation,
	validateDraft,
} from "#/engine/validate.ts";
import type { ProgrammeDto } from "#/lib/api-types.ts";
import { mineAnd, owned, uid } from "./context.ts";
import {
	activePainFlags,
	engineState,
	exerciseInfos,
	liftStates,
} from "./engine.ts";
import { goalOf, healthProfileInput } from "./health.ts";
import { applyHealthDraft, healthCtx } from "./health-drafts.ts";
import { HttpError } from "./http.ts";
import {
	activeConfig,
	activeProgramme,
	changeDaysPerWeek,
} from "./programme.ts";
import { saveRoutine } from "./routines.ts";
import { applyRunDraft, runCtx } from "./run/plan.ts";

const DAY = 86_400_000;
export const DRAFT_TTL_DAYS = 7;

const item = z.object({
	exerciseId: z.string().min(1).max(64),
	sets: z.number().int(),
	repMin: z.number().int(),
	repMax: z.number().int(),
	targetRir: z.number().nullable().default(2),
	targetLoadKg: z.number().nullable().default(null),
});

/** Shape check only; the limits are the engine's (validate.ts), so it can explain them. */
export const draftPayload = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("tweak_exercise"),
		exerciseId: z.string().min(1).max(64),
		changes: z
			.object({
				sets: z.number().int().optional(),
				repMin: z.number().int().optional(),
				repMax: z.number().int().optional(),
				targetRir: z.number().optional(),
				targetLoadKg: z.number().nullable().optional(),
			})
			.strict(),
	}),
	z.object({
		kind: z.literal("swap_exercise"),
		fromExerciseId: z.string().min(1).max(64),
		toExerciseId: z.string().min(1).max(64),
	}),
	z.object({
		kind: z.literal("new_routine"),
		name: z.string().max(80),
		exercises: z.array(item).max(20),
	}),
	z.object({ kind: z.literal("days_per_week"), days: z.number().int() }),
	z.object({
		kind: z.literal("runner_strength"),
		adds: z
			.array(
				z.object({
					routineId: z.string().min(1).max(64),
					week: z.number().int(),
					exerciseId: z.string().min(1).max(64),
					sets: z.number().int(),
					repMin: z.number().int(),
					repMax: z.number().int(),
					targetRir: z.number(),
				}),
			)
			.max(60),
	}),
	z.object({
		kind: z.literal("move_run"),
		key: z.string().min(1).max(32),
		toDate: z.string().max(10),
	}),
	z.object({
		kind: z.literal("run_goal"),
		goal: z.enum(GOAL_ORDER as [Goal, ...Goal[]]),
		raceDate: z.string().max(10).nullable().optional(),
	}),
	z.object({
		kind: z.literal("run_type"),
		key: z.string().min(1).max(32),
		type: z.enum(["walk_run", "easy", "strides", "quality", "long"]),
		minutes: z.number().optional(),
	}),
	// Health & energy (engine/health/drafts.ts).
	z.object({
		kind: z.literal("health_swap"),
		slot: z.string().min(1).max(24),
		toExerciseId: z.string().min(1).max(64),
	}),
	z.object({
		kind: z.literal("health_move"),
		itemId: z.string().min(1).max(8),
		toDay: z.number().int(),
	}),
	z.object({
		kind: z.literal("health_short"),
		itemId: z.string().min(1).max(8),
	}),
	z.object({
		kind: z.literal("health_modality"),
		itemId: z.string().min(1).max(8),
		modality: z.enum(ACTIVITY_KINDS),
	}),
	z.object({
		kind: z.literal("health_equipment"),
		equipment: healthProfileInput.shape.equipment,
	}),
	z.object({
		kind: z.literal("health_schedule"),
		days: z.array(z.number().int()).max(7).optional(),
		minutes: z
			.union([z.literal(20), z.literal(30), z.literal(45), z.literal(60)])
			.optional(),
		gymDays: z.array(z.number().int()).max(7).optional(),
	}),
]);

export type DraftDto = {
	id: string;
	source: "coach" | "engine";
	kind: DraftPayload["kind"];
	payload: DraftPayload;
	rationale: string;
	status: "pending" | "applied" | "rejected" | "blocked" | "expired";
	validation: Validation;
	conversationId: string | null;
	createdAt: number;
	decidedAt: number | null;
};

/** Working sets logged in the given finished sessions, per exercise (warm-ups excluded). */
function loggedSets(sessionIds: string[]): DoneSets[] {
	if (sessionIds.length === 0) return [];
	return db
		.select({ exerciseId: setLogs.exerciseId, sets: sql<number>`count(*)` })
		.from(setLogs)
		.where(
			mineAnd(
				setLogs,
				inArray(setLogs.sessionId, sessionIds),
				isNotNull(setLogs.completedAt),
				isNull(setLogs.deletedAt),
				ne(setLogs.setType, "warmup"),
			),
		)
		.groupBy(setLogs.exerciseId)
		.all();
}

/** The remaining plan as the validator sees it. */
export function planSnapshot(
	programme: ProgrammeDto | null = activeProgramme(),
	deloadRecommended?: boolean,
): PlanSnapshot | null {
	if (!programme || programme.currentWeek == null) return null;
	const current = programme.currentWeek;
	const recommended =
		deloadRecommended ??
		(() => {
			const e = engineState({
				states: liftStates(),
				programme,
				config: activeConfig(),
			});
			return e.deload.recommend && !e.deload.dismissed;
		})();
	const weeks = programme.weeks
		.filter((w) => w.week >= current)
		.map((w) => ({
			week: w.week,
			phase: w.phase,
			deload: w.phase === "deload" || Boolean(w.reactiveDeload),
			sessions: programme.sessions
				.filter((s) => s.week === w.week && !s.doneSessionId)
				.map((s) => ({
					routineId: s.id,
					week: s.week,
					day: s.day,
					title: s.name,
					exercises: s.exercises.map((e) => ({
						id: e.id,
						exerciseId: e.exerciseId,
						sets: e.sets,
						repMin: e.repMin,
						repMax: e.repMax,
						targetRir: e.targetRir,
						targetLoadKg: e.targetLoadKg,
					})),
				})),
		}));
	return {
		programmeId: programme.id,
		daysPerWeek: programme.daysPerWeek,
		currentWeek: current,
		lastWeek: programme.weeks.at(-1)?.week ?? current,
		weeks,
		doneThisWeek: loggedSets(
			programme.sessions
				.filter((s) => s.week === current && s.doneSessionId)
				.map((s) => s.doneSessionId as string),
		),
		deloadRecommended: recommended,
	};
}

export function validateCtx(
	plan = planSnapshot(),
	now = Date.now(),
): ValidateCtx {
	const infos = exerciseInfos();
	const states = liftStates();
	return {
		plan,
		exercise: (id) => infos.get(id),
		lastTopKg: (id) => {
			const last = states[id]?.exposures
				.filter((e) => e.mode !== "deload")
				.at(-1);
			if (!last) return null;
			const kgs = working(last)
				.map((s) => s.kg)
				.filter((k): k is number => k != null);
			return kgs.length ? Math.max(...kgs) : null;
		},
		painFlags: activePainFlags().map((f) => ({
			region: f.region,
			level: f.level,
		})),
		run: runCtx(),
		health: goalOf().goal === "health" ? healthCtx(now) : null,
	};
}

function toDto(r: typeof coachDrafts.$inferSelect): DraftDto {
	return {
		id: r.id,
		source: r.source as DraftDto["source"],
		kind: r.kind as DraftDto["kind"],
		payload: r.payload as DraftPayload,
		rationale: r.rationale,
		status: r.status as DraftDto["status"],
		validation: r.validation as Validation,
		conversationId: r.conversationId,
		createdAt: r.createdAt,
		decidedAt: r.decidedAt,
	};
}

export function createDraft(input: {
	source: "coach" | "engine";
	payload: DraftPayload;
	rationale: string;
	conversationId?: string | null;
	ctx?: ValidateCtx;
}): DraftDto {
	const validation = validateDraft(input.payload, input.ctx ?? validateCtx());
	const row = db
		.insert(coachDrafts)
		.values({
			userId: uid(),
			id: crypto.randomUUID(),
			conversationId: input.conversationId ?? null,
			source: input.source,
			kind: input.payload.kind,
			payload: input.payload,
			rationale: input.rationale.slice(0, 2000),
			status: validation.ok ? "pending" : "blocked",
			validation,
		})
		.returning()
		.get();
	return toDto(row);
}

function expireOld(now = Date.now()) {
	db.update(coachDrafts)
		.set({ status: "expired", decidedAt: now })
		.where(
			mineAnd(
				coachDrafts,
				eq(coachDrafts.status, "pending"),
				lt(coachDrafts.createdAt, now - DRAFT_TTL_DAYS * DAY),
			),
		)
		.run();
}

export function listDrafts(status?: string[]): DraftDto[] {
	expireOld();
	return db
		.select()
		.from(coachDrafts)
		.where(
			mineAnd(
				coachDrafts,
				status ? inArray(coachDrafts.status, status) : undefined,
			),
		)
		.orderBy(desc(coachDrafts.createdAt))
		.limit(50)
		.all()
		.map(toDto);
}

/** A draft with its validation re-run against today's plan (pending ones only). */
export function getDraft(
	id: string,
): DraftDto & { names: Record<string, string> } {
	expireOld();
	const r = db.select().from(coachDrafts).where(owned(coachDrafts, id)).get();
	if (!r) throw new HttpError(404, "not found");
	const dto = toDto(r);
	const ctx = validateCtx();
	if (dto.status === "pending")
		dto.validation = validateDraft(dto.payload, ctx);
	const ids = new Set<string>();
	const p = dto.payload;
	if (p.kind === "tweak_exercise") ids.add(p.exerciseId);
	if (p.kind === "swap_exercise") {
		ids.add(p.fromExerciseId);
		ids.add(p.toExerciseId);
	}
	if (p.kind === "new_routine")
		for (const e of p.exercises) ids.add(e.exerciseId);
	if (p.kind === "runner_strength")
		for (const a of p.adds) ids.add(a.exerciseId);
	const names: Record<string, string> = {};
	for (const i of ids) names[i] = ctx.exercise(i)?.name ?? i;
	return { ...dto, names };
}

export function rejectDraft(id: string): DraftDto {
	const r = db
		.update(coachDrafts)
		.set({ status: "rejected", decidedAt: Date.now() })
		.where(
			and(
				owned(coachDrafts, id),
				inArray(coachDrafts.status, ["pending", "blocked"]),
			),
		)
		.returning()
		.get();
	if (!r) throw new HttpError(409, "draft is not open");
	return toDto(r);
}

export function applyDraft(id: string): DraftDto & { routineId?: string } {
	expireOld();
	const r = db.select().from(coachDrafts).where(owned(coachDrafts, id)).get();
	if (!r) throw new HttpError(404, "not found");
	if (r.status !== "pending") throw new HttpError(409, `draft is ${r.status}`);
	const payload = r.payload as DraftPayload;
	const ctx = validateCtx();
	const validation = validateDraft(payload, ctx);
	if (!validation.ok) {
		db.update(coachDrafts)
			.set({ validation })
			.where(owned(coachDrafts, id))
			.run();
		throw new HttpError(
			409,
			validation.violations.map((v) => v.message).join(" "),
		);
	}
	let routineId: string | undefined;
	// Claim the draft and write the plan together: if the draft stopped being pending, or any
	// plan write fails, nothing is kept (nested transactions in the helpers become savepoints).
	const row = db.transaction((tx) => {
		const claimed = tx
			.update(coachDrafts)
			.set({ status: "applied", decidedAt: Date.now(), validation })
			.where(and(owned(coachDrafts, id), eq(coachDrafts.status, "pending")))
			.returning()
			.get();
		if (!claimed) throw new HttpError(409, "draft is no longer pending");
		if (payload.kind === "tweak_exercise" || payload.kind === "swap_exercise") {
			if (!ctx.plan) throw new HttpError(409, "no programme");
			const phase = new Map(
				ctx.plan.weeks.flatMap((w) =>
					w.sessions.map((s) => [s.routineId, w.phase]),
				),
			);
			for (const e of applyToPlan(ctx.plan, payload, ctx).edits) {
				if (!e.before.id) continue;
				const stored = tx
					.select()
					.from(routineExercises)
					.where(owned(routineExercises, e.before.id))
					.get();
				const inPhase = phase.get(e.routineId);
				if (!stored || !inPhase) continue;
				tx.update(routineExercises)
					.set({
						exerciseId: e.after.exerciseId,
						sets: e.after.sets,
						repMin: e.after.repMin,
						repMax: e.after.repMax,
						targetRir: e.after.targetRir,
						targetLoadKg: e.after.targetLoadKg,
						...(payload.kind === "swap_exercise" && {
							restSeconds: swappedRest(
								{
									...stored,
									role: stored.role as Role,
									mechanic: ctx.exercise(stored.exerciseId)?.mechanic,
								},
								{
									exerciseId: e.after.exerciseId,
									mechanic: ctx.exercise(e.after.exerciseId)?.mechanic,
								},
								inPhase,
							),
						}),
					})
					.where(owned(routineExercises, e.before.id))
					.run();
			}
		} else if (payload.kind === "days_per_week") {
			changeDaysPerWeek(payload.days);
		} else if (payload.kind === "runner_strength") {
			for (const a of payload.adds) {
				if (
					!tx
						.select({ id: routines.id })
						.from(routines)
						.where(owned(routines, a.routineId))
						.get()
				)
					throw new HttpError(409, "unknown routine");
				const info = ctx.exercise(a.exerciseId);
				const position =
					(tx
						.select({ n: sql<number>`max(${routineExercises.position})` })
						.from(routineExercises)
						.where(
							mineAnd(
								routineExercises,
								eq(routineExercises.routineId, a.routineId),
							),
						)
						.get()?.n ?? -1) + 1;
				tx.insert(routineExercises)
					.values({
						userId: uid(),
						id: crypto.randomUUID(),
						routineId: a.routineId,
						exerciseId: a.exerciseId,
						position,
						supersetGroup: null,
						sets: a.sets,
						repMin: a.repMin,
						repMax: a.repMax,
						targetRir: a.targetRir,
						targetLoadKg: null,
						restSeconds: info?.mechanic === "isolation" ? 90 : 120,
						warmup: false,
						role: "accessory",
					})
					.run();
			}
		} else if (
			payload.kind === "move_run" ||
			payload.kind === "run_goal" ||
			payload.kind === "run_type"
		) {
			applyRunDraft(payload);
		} else if (isHealthDraft(payload)) {
			applyHealthDraft(payload);
		} else if (payload.kind === "new_routine") {
			routineId = saveRoutine({
				name: payload.name.trim(),
				notes: r.rationale.slice(0, 2000),
				exercises: payload.exercises.map((e) => {
					const info = ctx.exercise(e.exerciseId);
					const isolation = info?.mechanic === "isolation";
					return {
						exerciseId: e.exerciseId,
						supersetGroup: null,
						sets: e.sets,
						repMin: e.repMin,
						repMax: e.repMax,
						targetRir: e.targetRir,
						targetLoadKg: e.targetLoadKg,
						restSeconds: isolation ? 90 : 150,
						warmup: !isolation,
						role: isolation ? "accessory" : "secondary",
						notes: "",
					};
				}),
			});
		}
		return claimed;
	});
	return { ...toDto(row), routineId };
}

/**
 * Runner strength (engine/run/strength.ts): the engine drafts what the remaining build weeks
 * lack, and the same validator decides; the owner applies it like any other draft.
 */
export function proposeRunnerStrength(): DraftDto {
	const plan = planSnapshot();
	if (!plan)
		throw new HttpError(409, "There is no active programme to add to.");
	const doneIds = plan.doneThisWeek.map((d) => d.exerciseId);
	const adds = runnerAdditions(plan, doneIds);
	return createDraft({
		source: "engine",
		payload: { kind: "runner_strength", adds },
		rationale:
			"Running needs strong quads, hips and calves. These fill the gaps in the remaining build weeks: hip abduction, hip extension and calf raises with the knee straight and bent (02 §3.3).",
	});
}
