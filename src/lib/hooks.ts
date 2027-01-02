import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { asReadiness, type DailyCheckin } from "#/engine/health/checkin.ts";
import type { SessionPlan } from "#/engine/health/session.ts";
import type { Checkin } from "#/engine/readiness.ts";
import { DEFAULT_UI, type UiPrefs } from "#/engine/settings.ts";
import { api } from "./api.ts";
import type {
	ActiveSession,
	ExerciseSummary,
	RoutineDto,
} from "./api-types.ts";
import {
	commit,
	flush,
	getState,
	letGoOfOld,
	useApp,
	workoutCtx,
} from "./app-store.ts";
import {
	neverBegun,
	readinessOf,
	startPlanned,
	startSession,
} from "./workout.ts";

/** The show/hide switches from Settings (all shown until the account says otherwise). */
export function useUi(): UiPrefs {
	return useApp((s) => s.boot?.ui) ?? DEFAULT_UI;
}

export function useExerciseMap(): Map<string, ExerciseSummary> {
	const list = useApp((s) => s.boot?.exercises);
	return useMemo(() => new Map((list ?? []).map((e) => [e.id, e])), [list]);
}

/**
 * The workout in progress. On Health & energy, one from an earlier day with nothing done in it
 * doesn't count: starting another lets go of it.
 */
export function useUnfinished(now: number): ActiveSession | null {
	const active = useApp((s) => s.active);
	const boot = useApp((s) => s.boot);
	return boot?.goal === "health" && neverBegun(active, boot.activeSession, now)
		? null
		: active;
}

/**
 * Start a workout (from a routine or empty) and open the logger. Works offline. A readiness
 * check-in, if given, is judged against the earlier ones and may trim the prescriptions.
 */
export function useStartWorkout() {
	const navigate = useNavigate();
	return async (
		routine: RoutineDto | null,
		title: string,
		checkin: Checkin | null = null,
		/** An extra workout on top of the plan: its plan item (src/lib/extra.ts). */
		planItem: string | null = null,
	) => {
		if (getState().boot?.goal === "health") await letGoOfOld();
		if (getState().active) {
			await navigate({ to: "/workout" });
			return;
		}
		const earlier = getState().boot?.engine.checkins ?? [];
		const readiness = checkin ? readinessOf(checkin, earlier) : null;
		const ctx = workoutCtx(routine?.id ?? null, Date.now(), readiness);
		if (!ctx) return;
		await commit(
			startSession(ctx, {
				routine,
				title,
				programmeId: routine?.programmeId ?? null,
				checkin,
				planItem,
			}),
		);
		await navigate({ to: "/workout" });
	};
}

/** Start a Health & energy session from the week queue and open the logger. Works offline. */
export function useStartPlanned() {
	const navigate = useNavigate();
	return async (from: {
		plan: SessionPlan;
		title: string;
		planItem: string;
		checkin: DailyCheckin | null;
	}) => {
		await letGoOfOld();
		if (!getState().active) {
			const step = startPlanned(
				{
					now: Date.now(),
					tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
				},
				{
					plan: from.plan,
					title: from.title,
					planItem: from.planItem,
					checkin: from.checkin ? asReadiness(from.checkin) : null,
				},
			);
			await commit(step);
		}
		await navigate({ to: "/workout" });
	};
}

/** GET a server resource (history, exercise detail): these need the network. */
export function useFetch<T>(path: string | null) {
	const [state, setState] = useState<{
		data: T | null;
		error: boolean;
		loading: boolean;
	}>({ data: null, error: false, loading: true });
	const [nonce, setNonce] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the reload trigger
	useEffect(() => {
		if (!path) return;
		let live = true;
		setState((s) => ({ ...s, loading: true, error: false }));
		// Writes queued on this phone go first, so a just-finished workout is there.
		(getState().sync.pending > 0 ? flush() : Promise.resolve())
			.then(() => api<T>(path))
			.then((data) => live && setState({ data, error: false, loading: false }))
			.catch(
				() => live && setState((s) => ({ ...s, error: true, loading: false })),
			);
		return () => {
			live = false;
		};
	}, [path, nonce]);
	return { ...state, reload: () => setNonce((n) => n + 1) };
}
