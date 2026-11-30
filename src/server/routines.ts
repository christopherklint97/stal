import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import { exercises, routineExercises, routines } from "#/db/schema/index.ts";
import type { RoutineDto, RoutineExerciseDto } from "#/lib/api-types.ts";
import { mineAnd, owned, uid } from "./context.ts";
import { visibleExercise } from "./exercises.ts";
import { HttpError } from "./http.ts";

export const routineInput = z.object({
	id: z.string().min(1).max(64).optional(),
	name: z.string().trim().min(1).max(80),
	notes: z.string().max(2000).default(""),
	exercises: z
		.array(
			z.object({
				exerciseId: z.string().min(1).max(64),
				supersetGroup: z.string().max(8).nullable().default(null),
				sets: z.number().int().min(1).max(20),
				repMin: z.number().int().min(1).max(100),
				repMax: z.number().int().min(1).max(100),
				targetRir: z.number().min(0).max(5).nullable().default(null),
				targetLoadKg: z.number().min(0).max(1000).nullable().default(null),
				restSeconds: z.number().int().min(0).max(900),
				warmup: z.boolean().default(false),
				role: z.enum(["main", "secondary", "accessory"]).default("accessory"),
				notes: z.string().max(500).default(""),
			}),
		)
		.max(30),
});
export type RoutineInput = z.input<typeof routineInput>;

export function saveRoutine(input: z.infer<typeof routineInput>): string {
	const ids = [...new Set(input.exercises.map((e) => e.exerciseId))];
	if (ids.length > 0) {
		const found = db
			.select({ id: exercises.id })
			.from(exercises)
			.where(and(inArray(exercises.id, ids), visibleExercise()))
			.all();
		if (found.length !== ids.length)
			throw new HttpError(400, "unknown exercise");
	}
	const id = input.id ?? crypto.randomUUID();
	const userId = uid();
	const existing = db.select().from(routines).where(owned(routines, id)).get();
	// Another user's routine id behaves like an unknown one.
	if (
		!existing &&
		db
			.select({ id: routines.id })
			.from(routines)
			.where(eq(routines.id, id))
			.get()
	)
		throw new HttpError(404, "not found");
	db.transaction((tx) => {
		const row = { name: input.name, notes: input.notes, updatedAt: Date.now() };
		if (existing) tx.update(routines).set(row).where(owned(routines, id)).run();
		else
			tx.insert(routines)
				.values({ id, userId, ...row })
				.run();
		tx.delete(routineExercises)
			.where(mineAnd(routineExercises, eq(routineExercises.routineId, id)))
			.run();
		input.exercises.forEach((e, position) => {
			tx.insert(routineExercises)
				.values({
					userId,
					id: crypto.randomUUID(),
					routineId: id,
					position,
					...e,
					repMax: Math.max(e.repMin, e.repMax),
				})
				.run();
		});
	});
	return id;
}

export function archiveRoutine(id: string): void {
	const res = db
		.update(routines)
		.set({ archivedAt: Date.now() })
		.where(owned(routines, id))
		.returning({ id: routines.id })
		.all();
	if (res.length === 0) throw new HttpError(404, "not found");
}

/** The current user's routines with their exercises. `programmeId` null = their own templates. */
export function loadRoutines(where: {
	programmeId: string | null;
}): RoutineDto[] {
	const rows = db
		.select()
		.from(routines)
		.where(
			mineAnd(
				routines,
				where.programmeId
					? eq(routines.programmeId, where.programmeId)
					: isNull(routines.programmeId),
				isNull(routines.archivedAt),
			),
		)
		.orderBy(
			asc(routines.week),
			asc(routines.day),
			asc(routines.position),
			asc(routines.name),
		)
		.all();
	if (rows.length === 0) return [];
	const items = db
		.select()
		.from(routineExercises)
		.where(
			mineAnd(
				routineExercises,
				inArray(
					routineExercises.routineId,
					rows.map((r) => r.id),
				),
			),
		)
		.orderBy(asc(routineExercises.position))
		.all();
	const byRoutine = new Map<string, RoutineExerciseDto[]>();
	for (const i of items) {
		const list = byRoutine.get(i.routineId) ?? [];
		list.push({
			id: i.id,
			exerciseId: i.exerciseId,
			position: i.position,
			supersetGroup: i.supersetGroup,
			sets: i.sets,
			repMin: i.repMin,
			repMax: i.repMax,
			targetRir: i.targetRir,
			targetLoadKg: i.targetLoadKg,
			restSeconds: i.restSeconds,
			warmup: Boolean(i.warmup),
			role: i.role as RoutineExerciseDto["role"],
			notes: i.notes,
		});
		byRoutine.set(i.routineId, list);
	}
	return rows.map((r) => ({
		id: r.id,
		name: r.name,
		notes: r.notes,
		programmeId: r.programmeId,
		week: r.week,
		day: r.day,
		exercises: byRoutine.get(r.id) ?? [],
	}));
}
