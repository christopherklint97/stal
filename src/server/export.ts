// Full data export: JSON (every table that holds the owner's data) or CSV (one row per set).
import { asc, eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import * as s from "#/db/schema/index.ts";

export function exportJson() {
	return {
		format: "stal-export",
		version: 1,
		exportedAt: new Date().toISOString(),
		settings: db.select().from(s.appSettings).all(),
		customExercises: db
			.select()
			.from(s.exercises)
			.where(eq(s.exercises.source, "custom"))
			.all(),
		customExerciseMuscles: db
			.select({
				exerciseId: s.exerciseMuscles.exerciseId,
				muscle: s.exerciseMuscles.muscle,
				role: s.exerciseMuscles.role,
			})
			.from(s.exerciseMuscles)
			.innerJoin(s.exercises, eq(s.exercises.id, s.exerciseMuscles.exerciseId))
			.where(eq(s.exercises.source, "custom"))
			.all(),
		programmes: db.select().from(s.programmes).all(),
		mesocycles: db.select().from(s.mesocycles).all(),
		routines: db.select().from(s.routines).all(),
		routineExercises: db.select().from(s.routineExercises).all(),
		sessions: db.select().from(s.sessions).all(),
		sessionExercises: db.select().from(s.sessionExercises).all(),
		sets: db.select().from(s.setLogs).all(),
		personalRecords: db.select().from(s.personalRecords).all(),
		runPlans: db.select().from(s.runPlans).all(),
		runs: db.select().from(s.runs).all(),
		painCheckins: db.select().from(s.painCheckins).all(),
		healthMetrics: db.select().from(s.healthMetrics).all(),
		// Raw FIT bytes stay out of the JSON; the parsed runs above carry their data.
		fitFiles: db
			.select({
				id: s.fitFiles.id,
				filename: s.fitFiles.filename,
				size: s.fitFiles.size,
				sha256: s.fitFiles.sha256,
				runId: s.fitFiles.runId,
				error: s.fitFiles.error,
			})
			.from(s.fitFiles)
			.all(),
	};
}

const CSV_COLUMNS = [
	"session_id",
	"session_title",
	"started_at",
	"exercise_id",
	"exercise",
	"exercise_order",
	"set_order",
	"set_type",
	"weight_kg",
	"reps",
	"rpe",
	"rir",
	"e1rm_kg",
	"completed_at",
	"target_reps",
	"target_weight_kg",
	"target_rir",
	"notes",
] as const;

export function csvCell(v: unknown): string {
	if (v == null) return "";
	const str = String(v);
	// Quote anything with separators or quotes; neutralise spreadsheet formulas.
	const safe = /^[=+\-@\t\r]/.test(str) && !/^-?\d/.test(str) ? `'${str}` : str;
	return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function exportCsv(): string {
	const rows = db
		.select({
			sessionId: s.sessions.id,
			title: s.sessions.title,
			startedAt: s.sessions.startedAt,
			exerciseId: s.setLogs.exerciseId,
			exercise: s.exercises.name,
			entryPos: s.sessionExercises.position,
			pos: s.setLogs.position,
			setType: s.setLogs.setType,
			weightKg: s.setLogs.weightKg,
			reps: s.setLogs.reps,
			rpe: s.setLogs.rpe,
			rir: s.setLogs.rir,
			e1rm: s.setLogs.e1rmKg,
			completedAt: s.setLogs.completedAt,
			targetReps: s.setLogs.targetReps,
			targetWeightKg: s.setLogs.targetWeightKg,
			targetRir: s.setLogs.targetRir,
			notes: s.setLogs.notes,
			setDeleted: s.setLogs.deletedAt,
			entryDeleted: s.sessionExercises.deletedAt,
			sessionDeleted: s.sessions.deletedAt,
		})
		.from(s.setLogs)
		.innerJoin(
			s.sessionExercises,
			eq(s.sessionExercises.id, s.setLogs.sessionExerciseId),
		)
		.innerJoin(s.sessions, eq(s.sessions.id, s.setLogs.sessionId))
		.innerJoin(s.exercises, eq(s.exercises.id, s.setLogs.exerciseId))
		.orderBy(
			asc(s.sessions.startedAt),
			asc(s.sessionExercises.position),
			asc(s.setLogs.position),
		)
		.all()
		.filter(
			(r) =>
				r.completedAt != null &&
				!r.setDeleted &&
				!r.entryDeleted &&
				!r.sessionDeleted,
		);
	const iso = (n: number | null) =>
		n == null ? null : new Date(n).toISOString();
	const lines = [CSV_COLUMNS.join(",")];
	for (const r of rows)
		lines.push(
			[
				r.sessionId,
				r.title,
				iso(r.startedAt),
				r.exerciseId,
				r.exercise,
				r.entryPos + 1,
				r.pos + 1,
				r.setType,
				r.weightKg,
				r.reps,
				r.rpe,
				r.rir,
				r.e1rm,
				iso(r.completedAt),
				r.targetReps,
				r.targetWeightKg,
				r.targetRir,
				r.notes,
			]
				.map(csvCell)
				.join(","),
		);
	return `${lines.join("\r\n")}\r\n`;
}
