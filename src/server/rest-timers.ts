// Rest-timer backup: the phone runs the timer itself (end timestamp, wake lock, sound); the
// server also sends a web push at the end time in case the phone is locked or the app is in
// the background. Best effort: push delivery is up to Apple/Google and may be late or dropped.
// Timers belong to the user who started them; the push goes only to that user's devices.
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { restTimers } from "#/db/schema/index.ts";
import { mine, owned, runAsUserId, uid } from "./context.ts";
import { HttpError } from "./http.ts";
import { pushToUser } from "./push.ts";

const armed = new Map<string, ReturnType<typeof setTimeout>>();

/** Longest rest we accept (design choice: anything longer is a mistake). */
const MAX_REST_MS = 30 * 60_000;
/** Timers that ended longer ago than this are not sent late after a restart. */
const LATE_GRACE_MS = 60_000;

export type TimerInput = {
	id: string;
	endsAt: number;
	label: string;
	sessionId: string | null;
};

export function upsertTimer(t: TimerInput, now = Date.now()): void {
	const endsAt = Math.min(t.endsAt, now + MAX_REST_MS);
	const saved = db
		.insert(restTimers)
		.values({ ...t, endsAt, userId: uid() })
		.onConflictDoUpdate({
			target: restTimers.id,
			set: { endsAt, label: t.label, sentAt: null, cancelledAt: null },
			setWhere: mine(restTimers),
		})
		.returning({ id: restTimers.id })
		.all();
	// The id is another user's timer: leave it alone.
	if (saved.length === 0) throw new HttpError(404, "not found");
	arm(t.id, endsAt, now);
}

export function cancelTimer(id: string): void {
	const res = db
		.update(restTimers)
		.set({ cancelledAt: Date.now() })
		.where(owned(restTimers, id))
		.returning({ id: restTimers.id })
		.all();
	if (res.length === 0) return;
	clearTimeout(armed.get(id));
	armed.delete(id);
}

function arm(id: string, endsAt: number, now: number) {
	clearTimeout(armed.get(id));
	const handle = setTimeout(() => void fire(id), Math.max(0, endsAt - now));
	(handle as { unref?: () => void }).unref?.();
	armed.set(id, handle);
}

/**
 * Fired by the server's own timer (also after a restart, outside any request), so the timer
 * is looked up by its id and the push runs as the user it belongs to.
 */
export async function fire(id: string): Promise<boolean> {
	armed.delete(id);
	const t = db.select().from(restTimers).where(eq(restTimers.id, id)).get();
	if (!t || t.sentAt || t.cancelledAt) return false;
	// Claim it first so a re-arm or restart can't send twice.
	db.update(restTimers)
		.set({ sentAt: Date.now() })
		.where(eq(restTimers.id, id))
		.run();
	await runAsUserId(t.userId, () =>
		pushToUser(
			{
				title: "Rest over",
				body: t.label ? `Next: ${t.label}` : "Time for your next set.",
				path: "/workout",
				tag: "rest-timer",
			},
			120,
		),
	);
	return true;
}

/** After a restart: re-arm every user's timers that are still running (or only just ended). */
export function rearmTimers(now = Date.now()): number {
	const pending = db
		.select()
		.from(restTimers)
		.where(
			and(
				isNull(restTimers.sentAt),
				isNull(restTimers.cancelledAt),
				gt(restTimers.endsAt, now - LATE_GRACE_MS),
			),
		)
		.all();
	for (const t of pending) arm(t.id, t.endsAt, now);
	return pending.length;
}
