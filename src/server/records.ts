// Stored PR history, rebuilt per (user, exercise) from its sets whenever they change. Same replay as
// the phone's in-session alerts (src/engine/records.ts), so both agree.
import {
	and,
	countDistinct,
	eq,
	inArray,
	isNotNull,
	isNull,
	ne,
} from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	personalRecords,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { type PrSet, replay } from "#/engine/records.ts";
import { mine, mineAnd, uid } from "./context.ts";

/**
 * Which sets count: the current user's completed ones, their entry and session not deleted. For
 * a query on set_log joined with its entry and session. `finished` leaves out the workout in
 * progress, for history and statistics.
 */
export const setCounts = (exerciseId?: string, finished = false) =>
	mineAnd(
		setLogs,
		mine(sessions),
		exerciseId ? eq(setLogs.exerciseId, exerciseId) : undefined,
		isNotNull(setLogs.completedAt),
		isNull(setLogs.deletedAt),
		isNull(sessionExercises.deletedAt),
		isNull(sessions.deletedAt),
		finished ? isNotNull(sessions.endedAt) : undefined,
	);

/** The sets that count, with what records and prescriptions need. */
export function countedSets(exerciseId?: string) {
	return db
		.select({
			id: setLogs.id,
			sessionId: setLogs.sessionId,
			exerciseId: setLogs.exerciseId,
			position: setLogs.position,
			entryPosition: sessionExercises.position,
			weightKg: setLogs.weightKg,
			reps: setLogs.reps,
			seconds: setLogs.seconds,
			targetSeconds: setLogs.targetSeconds,
			rpe: setLogs.rpe,
			rir: setLogs.rir,
			setType: setLogs.setType,
			completedAt: setLogs.completedAt,
			e1rmKg: setLogs.e1rmKg,
			startedAt: sessions.startedAt,
		})
		.from(setLogs)
		.innerJoin(
			sessionExercises,
			eq(sessionExercises.id, setLogs.sessionExerciseId),
		)
		.innerJoin(sessions, eq(sessions.id, setLogs.sessionId))
		.where(setCounts(exerciseId))
		.all();
}

/** What was done in a workout: its working sets that count. */
export type WorkDone = {
	sets: number;
	exercises: Set<string>;
	/** When the last one was completed. */
	lastSetAt: number;
};

/** The work done in these workouts; one without a working set has no entry. */
export function workIn(sessionIds: readonly string[]): Map<string, WorkDone> {
	const out = new Map<string, WorkDone>();
	if (sessionIds.length === 0) return out;
	for (const x of db
		.select({
			sessionId: setLogs.sessionId,
			exerciseId: setLogs.exerciseId,
			at: setLogs.completedAt,
		})
		.from(setLogs)
		.innerJoin(
			sessionExercises,
			eq(sessionExercises.id, setLogs.sessionExerciseId),
		)
		.innerJoin(sessions, eq(sessions.id, setLogs.sessionId))
		.where(
			and(
				setCounts(),
				inArray(setLogs.sessionId, [...sessionIds]),
				ne(setLogs.setType, "warmup"),
			),
		)
		.all()) {
		const at = x.at as number;
		const w = out.get(x.sessionId) ?? {
			sets: 0,
			exercises: new Set(),
			lastSetAt: at,
		};
		w.sets++;
		w.exercises.add(x.exerciseId);
		w.lastSetAt = Math.max(w.lastSetAt, at);
		out.set(x.sessionId, w);
	}
	return out;
}

/**
 * Sets that beat an earlier best, per workout. One set can beat several (the most kg and the best
 * estimate, say) and still counts once. For these workouts, or for all of them.
 */
export function recordCounts(
	sessionIds?: readonly string[],
): Map<string, number> {
	return new Map(
		db
			.select({
				sessionId: personalRecords.sessionId,
				sets: countDistinct(personalRecords.setLogId),
			})
			.from(personalRecords)
			.where(
				mineAnd(
					personalRecords,
					sessionIds
						? inArray(personalRecords.sessionId, [...sessionIds])
						: undefined,
				),
			)
			.groupBy(personalRecords.sessionId)
			.all()
			.map((r) => [r.sessionId, r.sets]),
	);
}

/** Rebuild the current user's PRs for one exercise. */
export function rebuildRecords(exerciseId: string): void {
	const userId = uid();
	const { events } = replay(countedSets(exerciseId) as PrSet[]);
	db.transaction((tx) => {
		tx.delete(personalRecords)
			.where(
				mineAnd(personalRecords, eq(personalRecords.exerciseId, exerciseId)),
			)
			.run();
		for (const e of events)
			tx.insert(personalRecords)
				.values({
					userId,
					id: crypto.randomUUID(),
					exerciseId,
					kind: e.kind,
					reps: e.reps,
					value: e.value,
					previousValue: e.previous,
					weightKg: e.weightKg,
					setLogId: e.setId,
					sessionId: e.sessionId,
					achievedAt: e.achievedAt,
				})
				.run();
	});
}
