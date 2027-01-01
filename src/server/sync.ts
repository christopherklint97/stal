// Applies the phone's queued writes (src/lib/sync-ops.ts). Each op is validated and applied on
// its own, so one bad op can't block the rest of the queue; the phone keeps rejected ones.
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "#/db/index.ts";
import {
	exercises,
	sessionExercises,
	sessions,
	setLogs,
} from "#/db/schema/index.ts";
import { e1rmOfSet, round1 } from "#/engine/e1rm.ts";
import {
	begunEntry,
	begunSet,
	begunWorkout,
	type EntryRow,
	type OpKind,
	type OpResult,
	type SyncOp,
	syncOp,
} from "#/lib/sync-ops.ts";
import { recordDecision } from "./adapt.ts";
import { mine, mineAnd, owned, uid } from "./context.ts";
import { rebuildRecords } from "./records.ts";

/** Parents first: a set may arrive in the same batch as its session and entry. */
const KIND_ORDER: Record<OpKind, number> = { session: 0, entry: 1, set: 2 };

class Rejected extends Error {}

function isNewer(incoming: number, stored: number | undefined) {
	return stored === undefined || incoming >= stored;
}

/**
 * Whether an incoming row may replace the stored one: it's at least as new, and it doesn't bring
 * back a row deleted here. Ops carry the whole row, so an edit made before (or without seeing) a
 * delete from another device would otherwise undo the delete; nothing in the app restores a
 * deleted row on purpose.
 */
function replaces(
	incoming: { updatedAt: number; deletedAt: number | null },
	stored: { u: number; deletedAt: number | null } | undefined,
) {
	if (!stored) return true;
	if (stored.deletedAt != null && incoming.deletedAt == null) return false;
	return isNewer(incoming.updatedAt, stored.u);
}

/** The id exists, but under another user: refuse without saying so. */
function takenByOther(
	table: typeof sessions | typeof sessionExercises | typeof setLogs,
	id: string,
): boolean {
	return Boolean(
		db.select({ id: table.id }).from(table).where(eq(table.id, id)).get(),
	);
}

/** Shared library or the user's own custom exercise. */
function exerciseVisible(id: string): boolean {
	return Boolean(
		db
			.select({ id: exercises.id })
			.from(exercises)
			.where(
				and(
					eq(exercises.id, id),
					or(isNull(exercises.ownerUserId), eq(exercises.ownerUserId, uid())),
				),
			)
			.get(),
	);
}

/** Deleting a session or bringing it back changes which sets count. */
function touchSets(sessionId: string, touched: Set<string>) {
	for (const s of db
		.selectDistinct({ exerciseId: setLogs.exerciseId })
		.from(setLogs)
		.where(mineAnd(setLogs, eq(setLogs.sessionId, sessionId)))
		.all())
		touched.add(s.exerciseId);
}

/** Somebody did something in this stored session: the app may not delete it on its own. */
function begun(session: { id: string; endedAt: number | null; notes: string }) {
	return begunWorkout({
		session,
		entries: db
			.select({
				notes: sessionExercises.notes,
				effort: sessionExercises.effort,
			})
			.from(sessionExercises)
			.where(
				mineAnd(
					sessionExercises,
					eq(sessionExercises.sessionId, session.id),
					isNull(sessionExercises.deletedAt),
				),
			)
			.all() as Pick<EntryRow, "notes" | "effort">[],
		sets: db
			.select()
			.from(setLogs)
			.where(
				mineAnd(
					setLogs,
					eq(setLogs.sessionId, session.id),
					isNull(setLogs.deletedAt),
				),
			)
			.all(),
	});
}

/**
 * Something was logged in a session the app had deleted as never begun: it is back. It takes the
 * time of that write, so the device's later ones (the finish) still count as newer.
 */
function bringBack(sessionId: string, at: number, touched: Set<string>) {
	const back = db
		.update(sessions)
		.set({ deletedAt: null, autoDiscarded: false, updatedAt: at })
		.where(
			and(
				owned(sessions, sessionId),
				isNotNull(sessions.deletedAt),
				eq(sessions.autoDiscarded, true),
			),
		)
		.returning({ id: sessions.id })
		.get();
	if (back) touchSets(sessionId, touched);
}

/** Applies one op; false when it was skipped because the server's copy is newer or deleted. */
function applyOp(
	op: SyncOp,
	touched: Set<string>,
	finished: Set<string>,
): boolean {
	const userId = uid();
	if (op.kind === "session") {
		const r = op.row;
		const cur = db
			.select({
				u: sessions.updatedAt,
				id: sessions.id,
				endedAt: sessions.endedAt,
				notes: sessions.notes,
				deletedAt: sessions.deletedAt,
				auto: sessions.autoDiscarded,
			})
			.from(sessions)
			.where(owned(sessions, r.id))
			.get();
		if (!cur && takenByOther(sessions, r.id)) throw new Rejected("not found");
		const auto = r.deletedAt != null && r.autoDiscarded === true;
		if (auto && cur && (cur.deletedAt != null || begun(cur))) return false;
		// The app deleted it while another device was working in it: what was done or chosen
		// there wins, though it is older than the delete.
		const undo =
			cur?.deletedAt != null &&
			cur.auto === true &&
			(r.deletedAt != null || r.endedAt != null || r.notes.trim() !== "");
		if (!undo && !replaces(r, cur)) return false;
		const row = { ...r, autoDiscarded: auto };
		db.insert(sessions)
			.values({ ...row, userId })
			.onConflictDoUpdate({
				target: sessions.id,
				set: row,
				setWhere: mine(sessions),
			})
			.run();
		// This op finished it (not a replay or a later edit of a finished session).
		if (r.endedAt != null && r.deletedAt == null && cur?.endedAt == null)
			finished.add(r.id);
		touchSets(r.id, touched);
		return true;
	}
	if (op.kind === "entry") {
		const r = op.row;
		const session = db
			.select({ id: sessions.id })
			.from(sessions)
			.where(owned(sessions, r.sessionId))
			.get();
		if (!session) throw new Rejected("unknown session");
		if (!exerciseVisible(r.exerciseId)) throw new Rejected("unknown exercise");
		const cur = db
			.select({
				u: sessionExercises.updatedAt,
				sessionId: sessionExercises.sessionId,
				deletedAt: sessionExercises.deletedAt,
			})
			.from(sessionExercises)
			.where(owned(sessionExercises, r.id))
			.get();
		if (!cur && takenByOther(sessionExercises, r.id))
			throw new Rejected("not found");
		if (cur && cur.sessionId !== r.sessionId)
			throw new Rejected("entry moved session");
		if (!replaces(r, cur)) return false;
		db.insert(sessionExercises)
			.values({ ...r, userId })
			.onConflictDoUpdate({
				target: sessionExercises.id,
				set: r,
				setWhere: mine(sessionExercises),
			})
			.run();
		touched.add(r.exerciseId);
		if (r.deletedAt == null && begunEntry(r))
			bringBack(r.sessionId, r.updatedAt, touched);
		return true;
	}
	const r = op.row;
	const entry = db
		.select({
			sessionId: sessionExercises.sessionId,
			exerciseId: sessionExercises.exerciseId,
		})
		.from(sessionExercises)
		.where(owned(sessionExercises, r.sessionExerciseId))
		.get();
	if (!entry) throw new Rejected("unknown entry");
	if (entry.sessionId !== r.sessionId || entry.exerciseId !== r.exerciseId)
		throw new Rejected("set does not match its entry");
	const cur = db
		.select({
			u: setLogs.updatedAt,
			exerciseId: setLogs.exerciseId,
			deletedAt: setLogs.deletedAt,
		})
		.from(setLogs)
		.where(owned(setLogs, r.id))
		.get();
	if (!cur && takenByOther(setLogs, r.id)) throw new Rejected("not found");
	if (!replaces(r, cur)) return false;
	const est =
		r.completedAt != null && r.setType !== "warmup" ? e1rmOfSet(r) : null;
	const row = { ...r, e1rmKg: est == null ? null : round1(est) };
	db.insert(setLogs)
		.values({ ...row, userId })
		.onConflictDoUpdate({
			target: setLogs.id,
			set: row,
			setWhere: mine(setLogs),
		})
		.run();
	touched.add(r.exerciseId);
	if (cur) touched.add(cur.exerciseId);
	if (r.deletedAt == null && begunSet(r))
		bringBack(r.sessionId, r.updatedAt, touched);
	return true;
}

type Parsed = { opId: string; i: number } & (
	| { op: SyncOp }
	| { error: string }
);

function opIdOf(item: unknown, i: number): string {
	const v =
		item && typeof item === "object"
			? (item as { opId?: unknown }).opId
			: undefined;
	return typeof v === "string" && v ? v : `#${i}`;
}

export function applyOps(raw: readonly unknown[]): OpResult[] {
	const parsed: Parsed[] = raw.map((item, i) => {
		const res = syncOp.safeParse(item);
		const opId = opIdOf(item, i);
		return res.success
			? { opId, i, op: res.data }
			: { opId, i, error: res.error.issues[0]?.message ?? "invalid" };
	});
	const results = new Map<string, OpResult>();
	const touched = new Set<string>();
	const finished = new Set<string>();
	const valid: { opId: string; i: number; op: SyncOp }[] = [];
	for (const p of parsed) {
		if ("op" in p) valid.push(p);
		else
			results.set(p.opId, {
				opId: p.opId,
				status: "rejected",
				error: `invalid: ${p.error}`,
			});
	}
	valid.sort(
		(a, b) => KIND_ORDER[a.op.kind] - KIND_ORDER[b.op.kind] || a.i - b.i,
	);
	for (const { opId, op } of valid) {
		try {
			const applied = db.transaction(() => applyOp(op, touched, finished));
			// Done with this op either way; `stale` tells the phone its write lost to a newer or
			// deleted row here, so it can show the server's copy instead of reverting silently.
			results.set(
				opId,
				applied ? { opId, status: "ok" } : { opId, status: "ok", stale: true },
			);
		} catch (err) {
			if (err instanceof Rejected) {
				results.set(opId, { opId, status: "rejected", error: err.message });
			} else {
				console.error("[sync] op failed", op.kind, err);
				results.set(opId, { opId, status: "retry" });
			}
		}
	}
	for (const exerciseId of touched) rebuildRecords(exerciseId);
	// After the whole batch (sets arrive with or before their session's finish): log what the
	// rules engine decided for next time, once per session. A failure here never fails the sync.
	for (const sessionId of finished)
		try {
			recordDecision(sessionId);
		} catch (err) {
			console.error("[sync] engine decision log failed", err);
		}
	return parsed.map((p) => results.get(p.opId) as OpResult);
}
