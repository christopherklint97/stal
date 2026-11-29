// Persists a generated comeback programme: one routine per planned session (week × day), so
// planned-vs-actual is a join from session.routine_id. Loads are not stored: they are
// suggested at session start from logged history, falling back to the setup baselines.
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	mesocycles,
	programmes,
	routineExercises,
	routines,
	sessions,
} from "#/db/schema/index.ts";
import {
	generateComeback,
	MAIN_LIFT_EXERCISE,
	MAIN_LIFTS,
} from "#/engine/comeback.ts";
import type { ProgrammeDto, ProgrammeWeekMeta } from "#/lib/api-types.ts";
import { HttpError } from "./http.ts";
import { loadRoutines } from "./routines.ts";
import { getSettings } from "./settings.ts";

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

type Config = {
	input: z.infer<typeof comebackInput>;
	weeks: ProgrammeWeekMeta[];
	baselineE1rm: Record<string, number>;
};

export function createProgramme(input: z.infer<typeof comebackInput>): string {
	const plan = generateComeback(input, getSettings());
	const id = crypto.randomUUID();
	const baselineE1rm: Record<string, number> = {};
	for (const lift of MAIN_LIFTS) {
		const v = plan.startE1rm[lift];
		if (v != null) baselineE1rm[MAIN_LIFT_EXERCISE[lift]] = v;
	}
	const config: Config = {
		input,
		weeks: plan.weeks.map((w) => ({
			week: w.week,
			phase: w.phase,
			loadMultiplier: w.loadMultiplier,
		})),
		baselineE1rm,
	};
	db.transaction((tx) => {
		tx.update(programmes)
			.set({ status: "archived", updatedAt: Date.now() })
			.where(eq(programmes.status, "active"))
			.run();
		tx.insert(programmes)
			.values({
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
		for (const w of plan.weeks)
			for (const s of w.sessions) {
				const rid = crypto.randomUUID();
				tx.insert(routines)
					.values({
						id: rid,
						name: s.title,
						programmeId: id,
						mesocycleId: mesoIds[w.mesocycle],
						week: w.week,
						day: s.day,
						position: s.day,
					})
					.run();
				s.exercises.forEach((e, position) => {
					tx.insert(routineExercises)
						.values({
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
	});
	return id;
}

export function archiveProgramme(id: string): void {
	const res = db
		.update(programmes)
		.set({ status: "archived", updatedAt: Date.now() })
		.where(eq(programmes.id, id))
		.returning({ id: programmes.id })
		.all();
	if (res.length === 0) throw new HttpError(404, "not found");
}

export function activeProgramme(): ProgrammeDto | null {
	const p = db
		.select()
		.from(programmes)
		.where(eq(programmes.status, "active"))
		.get();
	if (!p) return null;
	const config = p.config as Config;
	const planned = loadRoutines({ programmeId: p.id });
	const done = new Map<string, string>();
	if (planned.length > 0)
		for (const s of db
			.select({ id: sessions.id, routineId: sessions.routineId })
			.from(sessions)
			.where(
				and(
					inArray(
						sessions.routineId,
						planned.map((r) => r.id),
					),
					isNotNull(sessions.endedAt),
					isNull(sessions.deletedAt),
				),
			)
			.all())
			if (s.routineId) done.set(s.routineId, s.id);
	return {
		id: p.id,
		name: p.name,
		daysPerWeek: p.daysPerWeek,
		startDate: p.startDate,
		weeks: config.weeks,
		baselineE1rm: config.baselineE1rm,
		rationale: p.rationale,
		sessions: planned.map((r) => ({
			...r,
			week: r.week as number,
			day: r.day as number,
			doneSessionId: done.get(r.id) ?? null,
		})),
	};
}
