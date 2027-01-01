// The app's state on the phone. Reads come from the IndexedDB copy (works offline); every
// workout change goes to the outbox before the network is tried. One small store with
// useSyncExternalStore keeps it dependency-free.
import { useSyncExternalStore } from "react";
import type { ReadinessLevel } from "#/engine/readiness.ts";
import type { PrHit } from "#/engine/records.ts";
import { HOLD_LEAD_S } from "#/engine/timed.ts";
import { applyLocale } from "#/i18n/index.ts";
import type { Locale } from "#/i18n/locale.ts";
import { ApiError, api, setApiUser } from "./api.ts";
import type { ActiveSession, Bootstrap } from "./api-types.ts";
import { clearLocalData, idbOutboxStore, kvGet, kvSet } from "./idb.ts";
import { uuidv7 } from "./ids.ts";
import { Outbox } from "./outbox.ts";
import { LAST_USER_KEY, purgeUserCaches, syncCacheOwner } from "./pwa-cache.ts";
import type { SyncOp, SyncResponse } from "./sync-ops.ts";
import {
	type Ctx,
	ctxFor,
	discardSession,
	foldSession,
	letGo,
	type Step,
} from "./workout.ts";

export type RestTimer = {
	id: string;
	endsAt: number;
	durationMs: number;
	label: string;
	sessionId: string | null;
};

/** Holds and carries being timed: one clock at a time. */
export type HoldTimer = {
	/** The clock; it starts counting at `startsAt`, after a few seconds to get ready. */
	running: { setId: string; startsAt: number } | null;
	/** Sets with their first side timed and saved, waiting for the other one. */
	otherSide: string[];
};
const NO_HOLD: HoldTimer = { running: null, otherSide: [] };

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
	/** The account this device's data belongs to (null before the first sign-in). */
	user: Me | null;
	ready: boolean;
	boot: Bootstrap | null;
	active: ActiveSession | null;
	timer: RestTimer | null;
	hold: HoldTimer;
	sync: SyncStatus;
	prAlert: PrAlert | null;
};

/** The signed-in account, as /api/me returns it. */
export type Me = {
	id: string;
	username: string;
	displayName: string;
	role: "owner" | "member";
	/** The stored language choice; null = follow the browser. */
	locale: Locale | null;
};

const K = {
	user: "user",
	boot: "bootstrap",
	active: "active-session",
	timer: "rest-timer",
	hold: "hold-timer",
} as const;

let state: AppState = {
	ready: false,
	user: null,
	boot: null,
	active: null,
	timer: null,
	hold: NO_HOLD,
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

/**
 * A stable empty list for selector fallbacks (`s.boot?.x ?? NONE`): a fresh `[]` on every call
 * makes useSyncExternalStore see a new value each time and render forever.
 */
export const NONE: never[] = [];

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

export const outbox = new Outbox(idbOutboxStore, () => state.user?.id ?? null);

// --- sync loop -------------------------------------------------------------------------

const transport = (ops: SyncOp[], userId: string) =>
	api<SyncResponse>("/api/sync", { body: { ops, userId } });
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let flushing: Promise<void> | null = null;

async function refreshCounts() {
	const [pending, dead] = await Promise.all([outbox.pending(), outbox.dead()]);
	set({ sync: { ...state.sync, pending: pending.length, dead: dead.length } });
}

/** Rows whose last write lost to a newer or deleted copy on the server, until someone asks. */
const staleRows = new Set<string>();

/** Whether any of these rows' writes were skipped by the server since the last ask (clears them). */
export function takeStale(ids: Iterable<string>): boolean {
	let hit = false;
	for (const id of ids) if (staleRows.delete(id)) hit = true;
	return hit;
}

export function scheduleFlush(delayMs = 300) {
	clearTimeout(flushTimer);
	flushTimer = setTimeout(() => void flush(), delayMs);
}

export function flush(): Promise<void> {
	flushing ??= (async () => {
		set({ sync: { ...state.sync, syncing: true } });
		try {
			const { stale } = await outbox.flush(transport);
			for (const id of stale) staleRows.add(id);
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
			if (err instanceof ApiError && err.message === "user_mismatch") {
				// Another account signed in on this device meanwhile: its data must not mix
				// with this queue. Find out who it is; a switch wipes the local copy.
				await identify();
				return;
			}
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

// --- account -------------------------------------------------------------------------

function adoptAccount(user: Me | null) {
	set({ user });
	setApiUser(user?.id ?? null);
	applyLocale(user?.locale ?? null);
}

/** Forget everything this device holds for the previous account. */
async function resetDevice(): Promise<void> {
	await outbox.clear().catch(() => {});
	await clearLocalData().catch(() => {});
	await purgeUserCaches();
	set({
		boot: null,
		active: null,
		timer: null,
		hold: NO_HOLD,
		prAlert: null,
		sync: { ...state.sync, pending: 0, dead: 0, error: null },
	});
}

/**
 * Ask the server who is signed in. Same account: nothing changes. Another account: the
 * device's offline copy, write queue and cached responses are wiped first. The first sign-in
 * after accounts were introduced takes over changes queued before (they were made on this
 * phone by its owner). Offline: keep what we have.
 */
export async function identify(): Promise<Me | null> {
	let me: Me;
	try {
		me = await api<Me>("/api/me");
	} catch {
		return state.user;
	}
	const previous = state.user;
	if (previous && previous.id !== me.id) await resetDevice();
	else if (!previous) await outbox.adopt(me.id).catch(() => 0);
	await syncCacheOwner(me.id);
	await kvSet(K.user, me);
	adoptAccount(me);
	return me;
}

/** Save the language choice (null = the browser's) and switch the UI to it. */
export async function setLanguage(locale: Locale | null): Promise<void> {
	const me = await api<Me>("/api/me", { method: "PUT", body: { locale } });
	await kvSet(K.user, me);
	adoptAccount(me);
}

/**
 * Sign out: send what's queued, stop push to this device, end the session on the server, then
 * wipe the offline copy, the queue and the cached responses before showing the login page.
 */
export async function logout(): Promise<void> {
	await flush().catch(() => {});
	try {
		const reg = await navigator.serviceWorker?.getRegistration();
		const sub = await reg?.pushManager.getSubscription();
		if (sub) {
			await api("/api/push/unsubscribe", {
				body: { endpoint: sub.endpoint },
				redirectOn401: false,
			}).catch(() => {});
			await sub.unsubscribe().catch(() => false);
		}
	} catch {
		// no service worker or push: nothing to stop
	}
	await api("/api/auth/logout", { method: "POST", redirectOn401: false }).catch(
		() => {},
	);
	await resetDevice();
	try {
		localStorage.removeItem(LAST_USER_KEY);
	} catch {}
	adoptAccount(null);
	location.replace("/login");
}

export async function init() {
	if (state.ready || typeof window === "undefined") return;
	const user = (await kvGet<Me>(K.user)) ?? null;
	if (user) adoptAccount(user);
	await identify();
	const [boot, active, timer, hold] = await Promise.all([
		kvGet<Bootstrap>(K.boot),
		kvGet<ActiveSession | null>(K.active),
		kvGet<RestTimer | null>(K.timer),
		kvGet<HoldTimer | null>(K.hold),
	]);
	set({
		ready: true,
		boot: boot ?? null,
		active: active ?? null,
		timer: timer && timer.endsAt > Date.now() - 60_000 ? timer : null,
		hold: hold ? pickUpHold(hold, active ?? null) : NO_HOLD,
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
	await identify();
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

/**
 * The workout the server has open, asked now and with this device's writes in; undefined when
 * that can't be known. Offline, the service worker answers with the copy it kept: that one is
 * no newer than ours.
 */
async function serverWorkout(): Promise<ActiveSession | null | undefined> {
	try {
		if (state.sync.pending > 0) await flush();
		await refreshCounts();
		if (state.sync.pending > 0) return undefined;
		const boot = await api<Bootstrap>("/api/bootstrap");
		if (boot.serverTime <= (state.boot?.serverTime ?? 0)) return undefined;
		await kvSet(K.boot, boot);
		set({ boot });
		return boot.activeSession;
	} catch {
		return undefined;
	}
}

/** Before today's workout starts: let go of one from an earlier day that nobody began. */
export async function letGoOfOld(): Promise<void> {
	if (letGo(state.active, undefined, Date.now()) === "keep") return;
	// A slow network counts as none: she is waiting to start.
	const server = await Promise.race([
		serverWorkout(),
		new Promise<undefined>((ok) => setTimeout(() => ok(undefined), 5000)),
	]);
	const now = Date.now();
	const what = letGo(state.active, server, now);
	if (what === "keep" || !state.active) return;
	if (what === "discard")
		return commit(discardSession(state.active, now, true));
	set({ active: what.open });
	await kvSet(K.active, what.open);
}

export async function updateBoot(fn: (b: Bootstrap) => Bootstrap) {
	if (!state.boot) return;
	const boot = fn(state.boot);
	set({ boot });
	await kvSet(K.boot, boot);
}

// --- workout -------------------------------------------------------------------------

/** Context for workout transitions; `routineId` picks the programme week's phase and load. */
export function workoutCtx(
	routineId = state.active?.session.routineId ?? null,
	now = Date.now(),
	readiness: ReadinessLevel | null = null,
): Ctx | null {
	const boot = state.boot;
	if (!boot) return null;
	return ctxFor(boot, routineId, now, {
		tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
		readiness,
	});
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

// --- hold timer ----------------------------------------------------------------------

/** A clock that has run this long was forgotten: it stops without saving. */
export const HOLD_MAX_MS = 10 * 60_000;

/** The clock and waiting sides that still belong to an open set, when the app is reopened. */
function pickUpHold(hold: HoldTimer, active: ActiveSession | null): HoldTimer {
	const open = (id: string) =>
		active?.sets.some((s) => s.id === id && s.completedAt == null) === true;
	const { running } = hold;
	return {
		running:
			running &&
			open(running.setId) &&
			running.startsAt > Date.now() - HOLD_MAX_MS
				? running
				: null,
		otherSide: hold.otherSide.filter(open),
	};
}

/** Time a hold or carry. The rest is over once the next set starts. */
export async function startHold(setId: string) {
	void stopTimer({ cancelPush: true });
	await setHold({
		...state.hold,
		running: { setId, startsAt: Date.now() + HOLD_LEAD_S * 1000 },
	});
}

/** Stop the clock without saving. A first side that was saved stays, and waits for the other. */
export const cancelHold = () => setHold({ ...state.hold, running: null });

/** The clock was stopped and its seconds saved; `done` is false after the first of two sides. */
export const endHold = (setId: string, done: boolean) =>
	setHold({
		running: null,
		otherSide: [
			...state.hold.otherSide.filter((id) => id !== setId),
			...(done ? [] : [setId]),
		],
	});

async function setHold(hold: HoldTimer) {
	set({ hold });
	await kvSet(K.hold, hold);
}

// --- outbox maintenance --------------------------------------------------------------

export async function retryDead() {
	await outbox.retryDead();
	await refreshCounts();
	await flush();
}
