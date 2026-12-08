// Data export of the signed-in user: JSON (every table that holds their data) or CSV (one row
// per set). Never other users' rows, accounts, login sessions or server-wide settings.
import { and, asc, eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import * as s from "#/db/schema/index.ts";
import { addedKg, isBodyweightLoad } from "#/engine/settings.ts";
import { isTimed, isTimedSet } from "#/engine/timed.ts";
import { mine, mineAnd, uid } from "./context.ts";
import { loadTypesOf } from "./exercises.ts";

export function exportJson() {
	const ownCustom = and(
		eq(s.exercises.source, "custom"),
		eq(s.exercises.ownerUserId, uid()),
	);
	return {
		format: "stal-export",
		version: 1,
		exportedAt: new Date().toISOString(),
		settings: db
			.select({ key: s.userSettings.key, value: s.userSettings.value })
			.from(s.userSettings)
			.where(mine(s.userSettings))
			.all(),
		hiddenExercises: db
			.select({ exerciseId: s.userExercisePrefs.exerciseId })
			.from(s.userExercisePrefs)
			.where(mineAnd(s.userExercisePrefs, eq(s.userExercisePrefs.hidden, true)))
			.all()
			.map((r) => r.exerciseId),
		customExercises: db.select().from(s.exercises).where(ownCustom).all(),
		customExerciseMuscles: db
			.select({
				exerciseId: s.exerciseMuscles.exerciseId,
				muscle: s.exerciseMuscles.muscle,
				role: s.exerciseMuscles.role,
			})
			.from(s.exerciseMuscles)
			.innerJoin(s.exercises, eq(s.exercises.id, s.exerciseMuscles.exerciseId))
			.where(ownCustom)
			.all(),
		programmes: db.select().from(s.programmes).where(mine(s.programmes)).all(),
		mesocycles: db.select().from(s.mesocycles).where(mine(s.mesocycles)).all(),
		routines: db.select().from(s.routines).where(mine(s.routines)).all(),
		routineExercises: db
			.select()
			.from(s.routineExercises)
			.where(mine(s.routineExercises))
			.all(),
		sessions: db.select().from(s.sessions).where(mine(s.sessions)).all(),
		sessionExercises: db
			.select()
			.from(s.sessionExercises)
			.where(mine(s.sessionExercises))
			.all(),
		sets: db.select().from(s.setLogs).where(mine(s.setLogs)).all(),
		personalRecords: db
			.select()
			.from(s.personalRecords)
			.where(mine(s.personalRecords))
			.all(),
		engineDecisions: db
			.select()
			.from(s.engineDecisions)
			.where(mine(s.engineDecisions))
			.all(),
		runPlans: db.select().from(s.runPlans).where(mine(s.runPlans)).all(),
		runs: db.select().from(s.runs).where(mine(s.runs)).all(),
		painCheckins: db
			.select()
			.from(s.painCheckins)
			.where(mine(s.painCheckins))
			.all(),
		healthMetrics: db
			.select()
			.from(s.healthMetrics)
			.where(mine(s.healthMetrics))
			.all(),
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
			.where(mine(s.fitFiles))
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
	"seconds",
	"target_seconds",
	"load",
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
			seconds: s.setLogs.seconds,
			targetSeconds: s.setLogs.targetSeconds,
			category: s.exercises.category,
			force: s.exercises.force,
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
		.where(and(mine(s.setLogs), mine(s.sessions)))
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
	const loadTypes = loadTypesOf(rows.map((r) => r.exerciseId));
	const lines = [CSV_COLUMNS.join(",")];
	for (const r of rows) {
		// Holds and carries: seconds, and no effort rating even if one was stored.
		const timed = isTimedSet(r, {
			timed: isTimed({
				id: r.exerciseId,
				category: r.category,
				force: r.force,
			}),
		});
		// Bodyweight work: weight_kg is the weight added (empty for bodyweight alone) and load
		// reads "BW" or "BW +10 kg".
		const bodyweight =
			!timed && isBodyweightLoad({ loadType: loadTypes.get(r.exerciseId) });
		const added = bodyweight ? addedKg(r.weightKg) : null;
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
				bodyweight ? added : r.weightKg,
				r.reps,
				timed ? null : r.rpe,
				timed ? null : r.rir,
				r.e1rm,
				iso(r.completedAt),
				r.targetReps,
				r.targetWeightKg,
				timed ? null : r.targetRir,
				r.notes,
				r.seconds,
				r.targetSeconds,
				bodyweight ? (added == null ? "BW" : `BW +${added} kg`) : null,
			]
				.map(csvCell)
				.join(","),
		);
	}
	return `${lines.join("\r\n")}\r\n`;
}
