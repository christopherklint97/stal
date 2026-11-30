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
import { coachDrafts, routineExercises, setLogs } from "#/db/schema/index.ts";
import { working } from "#/engine/progression.ts";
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
import {
	activePainFlags,
	engineState,
	exerciseInfos,
	liftStates,
} from "./engine.ts";
import { HttpError } from "./http.ts";
import {
	activeConfig,
	activeProgramme,
	changeDaysPerWeek,
} from "./programme.ts";
import { saveRoutine } from "./routines.ts";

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
			and(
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

export function validateCtx(plan = planSnapshot()): ValidateCtx {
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
			and(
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
		.where(status ? inArray(coachDrafts.status, status) : undefined)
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
	const r = db.select().from(coachDrafts).where(eq(coachDrafts.id, id)).get();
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
				eq(coachDrafts.id, id),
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
	const r = db.select().from(coachDrafts).where(eq(coachDrafts.id, id)).get();
	if (!r) throw new HttpError(404, "not found");
	if (r.status !== "pending") throw new HttpError(409, `draft is ${r.status}`);
	const payload = r.payload as DraftPayload;
	const ctx = validateCtx();
	const validation = validateDraft(payload, ctx);
	if (!validation.ok) {
		db.update(coachDrafts)
			.set({ validation })
			.where(eq(coachDrafts.id, id))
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
			.where(and(eq(coachDrafts.id, id), eq(coachDrafts.status, "pending")))
			.returning()
			.get();
		if (!claimed) throw new HttpError(409, "draft is no longer pending");
		if (payload.kind === "tweak_exercise" || payload.kind === "swap_exercise") {
			if (!ctx.plan) throw new HttpError(409, "no programme");
			for (const e of applyToPlan(ctx.plan, payload, ctx).edits) {
				if (!e.before.id) continue;
				tx.update(routineExercises)
					.set({
						exerciseId: e.after.exerciseId,
						sets: e.after.sets,
						repMin: e.after.repMin,
						repMax: e.after.repMax,
						targetRir: e.after.targetRir,
						targetLoadKg: e.after.targetLoadKg,
					})
					.where(eq(routineExercises.id, e.before.id))
					.run();
			}
		} else if (payload.kind === "days_per_week") {
			changeDaysPerWeek(payload.days);
		} else {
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
