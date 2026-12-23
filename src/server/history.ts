import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNotNull,
	isNull,
	lt,
	or,
} from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	exercises,
	personalRecords,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import {
	applySet,
	type Bests,
	emptyBests,
	type PrSet,
} from "#/engine/records.ts";
import { addedKg, isBodyweightLoad } from "#/engine/settings.ts";
import { topSet } from "#/engine/stats.ts";
import { tr } from "#/engine/text.ts";
import { heldOf, isTimed, isTimedEntry, tonnageOf } from "#/engine/timed.ts";
import type {
	ActiveSession,
	HistorySession,
	LastPerformance,
	SessionDetail,
} from "#/lib/api-types.ts";
import type { EntryRow, SessionRow, SetRow, SetType } from "#/lib/sync-ops.ts";
import { mineAnd, owned } from "./context.ts";
import { loadTypesOf, localName } from "./exercises.ts";
import { goalOf } from "./goal.ts";
import { HttpError } from "./http.ts";
import { programmeHistory } from "./programme.ts";
import { countedSets } from "./records.ts";

const fmtTop = (w: number | null, r: number | null, bodyweight = false) => {
	if (r == null) return null;
	// Bodyweight work: "BW × 10" alone, "+10 × 8" with weight added (src/lib/set-view.ts).
	if (bodyweight) {
		const added = addedKg(w);
		return `${added == null ? tr({ en: "BW", sv: "KV" }) : `+${Number(added.toFixed(2))}`} × ${r}`;
	}
	return w == null ? null : `${Number(w.toFixed(2))} × ${r}`;
};

/** Per exercise: last session's sets (ghost values), recent session-best e1RMs and bests. */
export function performanceSummary(excludeSessionId?: string) {
	const rows = countedSets().filter((r) => r.sessionId !== excludeSessionId);
	rows.sort(
		(a, b) =>
			a.startedAt - b.startedAt ||
			a.entryPosition - b.entryPosition ||
			a.position - b.position,
	);
	const last: Record<string, LastPerformance> = {};
	const sessionBest = new Map<string, Map<string, number>>();
	const bests: Record<string, Bests> = {};
	for (const r of rows) {
		const cur = last[r.exerciseId];
		if (!cur || cur.sessionId !== r.sessionId)
			last[r.exerciseId] = {
				sessionId: r.sessionId,
				startedAt: r.startedAt,
				sets: [],
			};
		last[r.exerciseId].sets.push({
			setType: r.setType as SetType,
			weightKg: r.weightKg,
			reps: r.reps,
			rpe: r.rpe,
			rir: r.rir,
			seconds: r.seconds,
		});
		if (r.e1rmKg != null) {
			const m = sessionBest.get(r.exerciseId) ?? new Map<string, number>();
			m.set(r.sessionId, Math.max(m.get(r.sessionId) ?? 0, r.e1rmKg));
			sessionBest.set(r.exerciseId, m);
		}
	}
	// PR bests replay in completion order, like the phone does.
	for (const r of [...rows].sort(
		(a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0),
	))
		bests[r.exerciseId] = applySet(
			bests[r.exerciseId] ?? emptyBests(),
			r as PrSet,
		);
	const recentE1rms: Record<string, number[]> = {};
	for (const [ex, m] of sessionBest)
		recentE1rms[ex] = [...m.values()].slice(-3);
	return { lastPerformance: last, recentE1rms, bests };
}

export function activeSession(): ActiveSession | null {
	const s = db
		.select()
		.from(sessions)
		.where(
			mineAnd(sessions, isNull(sessions.endedAt), isNull(sessions.deletedAt)),
		)
		.orderBy(desc(sessions.startedAt))
		.get();
	return s ? loadSession(s.id) : null;
}

function loadSession(id: string): ActiveSession {
	const s = db.select().from(sessions).where(owned(sessions, id)).get();
	if (!s) throw new HttpError(404, "not found");
	const { createdAt: _c, kind: _k, source: _s, userId: _u, ...session } = s;
	const entries = db
		.select()
		.from(sessionExercises)
		.where(
			mineAnd(
				sessionExercises,
				eq(sessionExercises.sessionId, id),
				isNull(sessionExercises.deletedAt),
			),
		)
		.orderBy(asc(sessionExercises.position))
		.all()
		.map(({ userId: _u, ...e }) => e) as EntryRow[];
	const sets = db
		.select()
		.from(setLogs)
		.where(
			mineAnd(setLogs, eq(setLogs.sessionId, id), isNull(setLogs.deletedAt)),
		)
		.orderBy(asc(setLogs.position))
		.all()
		.map(({ e1rmKg: _e, userId: _u, ...r }) => r) as SetRow[];
	return { session: session as SessionRow, entries, sets };
}

/** A workout's entries with their names and sets, as the workout page lists them. */
function namedEntries({
	entries,
	sets,
}: ReturnType<typeof loadSession>): SessionDetail["entries"] {
	const names = new Map(
		db
			.select({
				id: exercises.id,
				name: exercises.name,
				nameSv: exercises.nameSv,
			})
			.from(exercises)
			.where(
				inArray(
					exercises.id,
					entries.map((e) => e.exerciseId),
				),
			)
			.all()
			.map((e) => [e.id, localName(e)]),
	);
	return entries.map((e) => ({
		...e,
		name: names.get(e.exerciseId) ?? e.exerciseId,
		sets: sets.filter((s) => s.sessionExerciseId === e.id),
	}));
}

/**
 * The last finished workout of the same routine before this one: the routine itself, or the same
 * session of another programme week (each week has its own routine, under the same name).
 */
function previousOf(session: SessionRow): SessionDetail["previous"] {
	if (!session.routineId || !session.endedAt || goalOf().goal === "health")
		return null;
	const prev = db
		.select({ id: sessions.id })
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				isNotNull(sessions.endedAt),
				lt(sessions.startedAt, session.startedAt),
				or(
					eq(sessions.routineId, session.routineId),
					and(isNotNull(sessions.routineId), eq(sessions.title, session.title)),
				),
			),
		)
		.orderBy(desc(sessions.startedAt))
		.limit(1)
		.get();
	if (!prev) return null;
	const loaded = loadSession(prev.id);
	const before = loaded.session;
	const plan = programmeHistory();
	return {
		session: {
			id: before.id,
			startedAt: before.startedAt,
			endedAt: before.endedAt as number,
			title: before.title,
		},
		entries: namedEntries(loaded),
		light: [session, before].some(
			(s) => (plan.planOf(s)?.phase ?? "build") !== "build",
		),
	};
}

export function sessionDetail(id: string): Omit<SessionDetail, "decision"> {
	const loaded = loadSession(id);
	const { session } = loaded;
	if (session.deletedAt) throw new HttpError(404, "not found");
	const prs = db
		.select({
			setLogId: personalRecords.setLogId,
			kind: personalRecords.kind,
			reps: personalRecords.reps,
			value: personalRecords.value,
		})
		.from(personalRecords)
		.where(mineAnd(personalRecords, eq(personalRecords.sessionId, id)))
		.all();
	return {
		session,
		entries: namedEntries(loaded),
		prs,
		previous: previousOf(session),
	};
}

export function listHistory(
	before: number | null,
	limit = 20,
): HistorySession[] {
	const list = db
		.select()
		.from(sessions)
		.where(
			mineAnd(
				sessions,
				isNull(sessions.deletedAt),
				before ? lt(sessions.startedAt, before) : undefined,
			),
		)
		.orderBy(desc(sessions.startedAt))
		.limit(limit)
		.all();
	if (list.length === 0) return [];
	const ids = list.map((s) => s.id);
	const entries = db
		.select({
			id: sessionExercises.id,
			sessionId: sessionExercises.sessionId,
			exerciseId: sessionExercises.exerciseId,
			position: sessionExercises.position,
			name: exercises.name,
			nameSv: exercises.nameSv,
			category: exercises.category,
			force: exercises.force,
			progression: sessionExercises.progression,
		})
		.from(sessionExercises)
		.innerJoin(exercises, eq(exercises.id, sessionExercises.exerciseId))
		.where(
			mineAnd(
				sessionExercises,
				inArray(sessionExercises.sessionId, ids),
				isNull(sessionExercises.deletedAt),
			),
		)
		.orderBy(asc(sessionExercises.position))
		.all();
	const kept = new Set(entries.map((e) => e.id));
	const sets = db
		.select()
		.from(setLogs)
		.where(
			mineAnd(
				setLogs,
				inArray(setLogs.sessionId, ids),
				isNull(setLogs.deletedAt),
			),
		)
		.all()
		// Done, and not of an exercise removed from the workout: the statistics' rule.
		.filter((s) => s.completedAt != null && kept.has(s.sessionExerciseId));
	const timed = new Set(
		entries.flatMap((e) =>
			isTimed({ ...e, id: e.exerciseId }) ? e.exerciseId : [],
		),
	);
	const loadTypes = loadTypesOf(entries.map((e) => e.exerciseId));
	const prCounts = new Map<string, number>();
	for (const p of db
		.select({
			sessionId: personalRecords.sessionId,
			setLogId: personalRecords.setLogId,
		})
		.from(personalRecords)
		.where(mineAnd(personalRecords, inArray(personalRecords.sessionId, ids)))
		.all())
		prCounts.set(p.sessionId, (prCounts.get(p.sessionId) ?? 0) + 1);
	return list.map((s) => {
		const own = sets.filter((x) => x.sessionId === s.id);
		const work = own.filter((x) => x.setType !== "warmup");
		return {
			id: s.id,
			title: s.title,
			startedAt: s.startedAt,
			endedAt: s.endedAt,
			sets: work.length,
			// Holds and carries count as sets but add no kg.
			volumeKg: tonnageOf(work, (x) => ({ timed: timed.has(x.exerciseId) })),
			prs: prCounts.get(s.id) ?? 0,
			exercises: entries
				.filter(
					(e) =>
						e.sessionId === s.id &&
						work.some((x) => x.sessionExerciseId === e.id),
				)
				.map((e) => {
					const mine = work.filter((x) => x.sessionExerciseId === e.id);
					if (isTimedEntry(mine, { timed: timed.has(e.exerciseId) }, e)) {
						const held = heldOf(mine);
						return {
							exerciseId: e.exerciseId,
							name: localName(e),
							sets: mine.length,
							top: null,
							bestSeconds: held.length ? Math.max(...held) : null,
						};
					}
					const bodyweight = isBodyweightLoad({
						loadType: loadTypes.get(e.exerciseId),
					});
					const top = topSet(mine, { timed: false, bodyweight });
					return {
						exerciseId: e.exerciseId,
						name: localName(e),
						sets: mine.length,
						top: top ? fmtTop(top.weightKg, top.reps, bodyweight) : null,
					};
				}),
		};
	});
}
