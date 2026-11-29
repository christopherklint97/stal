// The app's state on the phone. Reads come from the IndexedDB copy (works offline); every
// workout change goes to the outbox before the network is tried. One small store with
// useSyncExternalStore keeps it dependency-free.
import { useSyncExternalStore } from "react";
import type { PrHit } from "#/engine/records.ts";
import { ApiError, api } from "./api.ts";
import type { ActiveSession, Bootstrap } from "./api-types.ts";
import { idbOutboxStore, kvGet, kvSet } from "./idb.ts";
import { uuidv7 } from "./ids.ts";
import { Outbox } from "./outbox.ts";
import type { SyncOp, SyncResponse } from "./sync-ops.ts";
import { type Ctx, foldSession, type Step } from "./workout.ts";

export type RestTimer = {
	id: string;
	endsAt: number;
	durationMs: number;
	label: string;
	sessionId: string | null;
};

export type SyncStatus = {
	pending: number;
	dead: number;
	syncing: boolean;
	lastOkAt: number | null;
	error: "offline" | "auth" | "server" | null;
};

export type PrAlert = {
	id: string;
	exerciseName: string;
	hit: PrHit;
	weightKg: number;
	reps: number;
};

export type AppState = {
	ready: boolean;
	boot: Bootstrap | null;
	active: ActiveSession | null;
	timer: RestTimer | null;
	sync: SyncStatus;
	prAlert: PrAlert | null;
};

const K = {
	boot: "bootstrap",
	active: "active-session",
	timer: "rest-timer",
} as const;

let state: AppState = {
	ready: false,
	boot: null,
	active: null,
	timer: null,
	sync: { pending: 0, dead: 0, syncing: false, lastOkAt: null, error: null },
	prAlert: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<AppState>) {
	state = { ...state, ...patch };
	for (const l of listeners) l();
}

export function getState() {
	return state;
}

export function useApp<T>(select: (s: AppState) => T): T {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		() => select(state),
		() => select(state),
	);
}

export const outbox = new Outbox(idbOutboxStore);

// --- sync loop -------------------------------------------------------------------------

const transport = (ops: SyncOp[]) =>
	api<SyncResponse>("/api/sync", { body: { ops } });
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let flushing: Promise<void> | null = null;

async function refreshCounts() {
	const [pending, dead] = await Promise.all([outbox.pending(), outbox.dead()]);
	set({ sync: { ...state.sync, pending: pending.length, dead: dead.length } });
}

export function scheduleFlush(delayMs = 300) {
	clearTimeout(flushTimer);
	flushTimer = setTimeout(() => void flush(), delayMs);
}

export function flush(): Promise<void> {
	flushing ??= (async () => {
		set({ sync: { ...state.sync, syncing: true } });
		try {
			await outbox.flush(transport);
			failures = 0;
			set({
				sync: {
					...state.sync,
					syncing: false,
					error: null,
					lastOkAt: Date.now(),
				},
			});
		} catch (err) {
			failures++;
			const error =
				err instanceof ApiError
					? err.status === 401 || err.status === 403
						? "auth"
						: "server"
					: "offline";
			set({ sync: { ...state.sync, syncing: false, error } });
			// Back off: 2 s, 4 s, ... up to 5 min; online/visibility events retry sooner.
			scheduleFlush(Math.min(300_000, 2000 * 2 ** Math.min(failures, 8)));
		} finally {
			flushing = null;
			await refreshCounts();
		}
	})();
	return flushing;
}

// --- boot ----------------------------------------------------------------------------

export async function init() {
	if (state.ready || typeof window === "undefined") return;
	const [boot, active, timer] = await Promise.all([
		kvGet<Bootstrap>(K.boot),
		kvGet<ActiveSession | null>(K.active),
		kvGet<RestTimer | null>(K.timer),
	]);
	set({
		ready: true,
		boot: boot ?? null,
		active: active ?? null,
		timer: timer && timer.endsAt > Date.now() - 60_000 ? timer : null,
	});
	await refreshCounts();
	window.addEventListener("online", () => void flush());
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") {
			void flush();
			void refresh();
		}
	});
	setInterval(() => {
		if (state.sync.pending > 0) void flush();
	}, 30_000);
	await flush();
	await refresh();
}

/** Fetch a fresh copy from the server (after pending writes went out). */
export async function refresh(): Promise<void> {
	if (state.sync.pending > 0) await flush();
	if (state.sync.pending > 0) return; // still offline: keep the local copy
	try {
		const boot = await api<Bootstrap>("/api/bootstrap");
		await kvSet(K.boot, boot);
		// The phone's own unfinished session is ahead of the server's; only adopt the
		// server's when this phone has none (e.g. a new phone).
		const active = state.active ?? boot.activeSession;
		if (active !== state.active) await kvSet(K.active, active);
		set({ boot, active });
	} catch {
		// offline or server down: the cached copy stays
	}
}

export async function updateBoot(fn: (b: Bootstrap) => Bootstrap) {
	if (!state.boot) return;
	const boot = fn(state.boot);
	set({ boot });
	await kvSet(K.boot, boot);
}

// --- workout -------------------------------------------------------------------------

/** Context for workout transitions; `routineId` picks the programme week's load factor. */
export function workoutCtx(
	routineId = state.active?.session.routineId ?? null,
	now = Date.now(),
): Ctx | null {
	const boot = state.boot;
	if (!boot) return null;
	const planned = boot.programme?.sessions.find((p) => p.id === routineId);
	const week = boot.programme?.weeks.find((w) => w.week === planned?.week);
	return {
		now,
		tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
		settings: boot.settings,
		exercises: new Map(boot.exercises.map((e) => [e.id, e])),
		lastPerformance: boot.lastPerformance,
		recentE1rms: boot.recentE1rms,
		baselineE1rm: boot.programme?.baselineE1rm ?? {},
		loadMultiplier: week?.loadMultiplier ?? 1,
	};
}

/**
 * Apply a workout change: the new state is shown at once and saved to IndexedDB together
 * with the queued writes; then a sync is scheduled.
 */
export async function commit(step: Step): Promise<void> {
	if (step.changes.length === 0) return;
	const s = step.state;
	const ended = s.session.endedAt != null || s.session.deletedAt != null;
	set({ active: ended ? null : s });
	const saves: Promise<unknown>[] = [kvSet(K.active, ended ? null : s)];
	for (const c of step.changes) saves.push(outbox.enqueue(c.kind, c.row));
	if (ended && state.boot) {
		const boot = foldSession(state.boot, s);
		set({ boot });
		saves.push(kvSet(K.boot, boot));
	}
	await Promise.all(saves);
	await refreshCounts();
	scheduleFlush();
}

export function showPr(alert: PrAlert | null) {
	set({ prAlert: alert });
}

// --- rest timer ----------------------------------------------------------------------

function postTimer(t: RestTimer) {
	void api("/api/rest-timer", {
		body: {
			id: t.id,
			endsAt: t.endsAt,
			label: t.label,
			sessionId: t.sessionId,
		},
		keepalive: true,
	}).catch(() => {});
}

export async function startTimer(
	seconds: number,
	label: string,
	sessionId: string | null,
) {
	if (state.timer)
		void api(`/api/rest-timer/${state.timer.id}/cancel`, {
			body: {},
			keepalive: true,
		}).catch(() => {});
	const t: RestTimer = {
		id: uuidv7(),
		endsAt: Date.now() + seconds * 1000,
		durationMs: seconds * 1000,
		label,
		sessionId,
	};
	set({ timer: t });
	await kvSet(K.timer, t);
	postTimer(t);
}

export async function adjustTimer(deltaSeconds: number) {
	const cur = state.timer;
	if (!cur) return;
	const endsAt = Math.max(Date.now() + 1000, cur.endsAt + deltaSeconds * 1000);
	const t = {
		...cur,
		endsAt,
		durationMs: Math.max(1000, cur.durationMs + deltaSeconds * 1000),
	};
	set({ timer: t });
	await kvSet(K.timer, t);
	postTimer(t);
}

export async function stopTimer(opts: { cancelPush: boolean }) {
	const cur = state.timer;
	if (!cur) return;
	set({ timer: null });
	await kvSet(K.timer, null);
	if (opts.cancelPush)
		void api(`/api/rest-timer/${cur.id}/cancel`, {
			body: {},
			keepalive: true,
		}).catch(() => {});
}

// --- outbox maintenance --------------------------------------------------------------

export async function retryDead() {
	await outbox.retryDead();
	await refreshCounts();
	await flush();
}
