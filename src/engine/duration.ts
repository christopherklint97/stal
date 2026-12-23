// How long a workout took, for every place that shows it. A workout someone forgot to finish has
// an end hours or days late, so the time stops a while after its last working set. Only what is
// shown is bounded; the stored start and end stay as they are.

/** Left for stretching and packing up after the last set (design choice). */
export const AFTER_LAST_SET_MS = 30 * 60_000;
/** Without a set there is nothing to go by; a mobility session is well inside this. */
export const NO_SETS_MAX_MS = 2 * 60 * 60_000;

/** `lastSetAt`: when the last working set was completed; null without one. */
export function workoutMs(w: {
	startedAt: number;
	endedAt: number | null;
	lastSetAt: number | null;
}): number {
	if (w.endedAt == null) return 0;
	const latest =
		w.lastSetAt != null
			? // A set can be stamped before the start when the times were changed afterwards.
				Math.max(w.lastSetAt, w.startedAt) + AFTER_LAST_SET_MS
			: w.startedAt + NO_SETS_MAX_MS;
	return Math.max(0, Math.min(w.endedAt, latest) - w.startedAt);
}

/** The latest completed set's time, or null. */
export const lastSetAt = (
	sets: readonly { completedAt?: number | null }[],
): number | null =>
	sets.reduce<number | null>(
		(m, s) =>
			s.completedAt == null ? m : Math.max(m ?? s.completedAt, s.completedAt),
		null,
	);
