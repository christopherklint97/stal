import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import type { Checkin } from "#/engine/readiness.ts";
import { api } from "./api.ts";
import type { ExerciseSummary, RoutineDto } from "./api-types.ts";
import { commit, flush, getState, useApp, workoutCtx } from "./app-store.ts";
import { readinessOf, startSession } from "./workout.ts";

export function useExerciseMap(): Map<string, ExerciseSummary> {
	const list = useApp((s) => s.boot?.exercises);
	return useMemo(() => new Map((list ?? []).map((e) => [e.id, e])), [list]);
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
	) => {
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
			}),
		);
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
