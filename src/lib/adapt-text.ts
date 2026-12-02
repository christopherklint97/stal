// Plain helpers behind "How your plan adapts" (src/components/adapt.tsx, src/routes/adapt.tsx):
// what counts as a change, the deload line and her last adjustment. No React, so tests use them.
import { format, type Messages } from "#/i18n/index.ts";
import type {
	AdaptDto,
	EngineChecks,
	ExerciseDecision,
} from "#/lib/api-types.ts";

/** Exercises whose load or reps next time differ from what was done. */
export function changedCount(exercises: ExerciseDecision[]): number {
	return exercises.filter(
		(e) => e.next.kg !== e.did.kg || e.next.reps !== e.did.reps,
	).length;
}

/** The deload check in one line: suggested, dismissed, blocked (and why), or not needed. */
export function deloadText(t: Messages, d: EngineChecks["deload"]): string {
	const vars = { n: d.agreeing, of: d.of };
	if (d.recommend) return format(t.adapt.rules.deloadYes, vars);
	if (d.dismissed) return format(t.adapt.rules.deloadDismissed, vars);
	if (d.blockedBy)
		return format(t.adapt.rules.deloadBlocked[d.blockedBy], vars);
	return format(t.adapt.rules.deloadNo, vars);
}

/**
 * When her week was last adjusted: her latest session, activity or (with check-ins on)
 * check-in. The Today card and the page both use this, so they agree.
 */
export function healthLastAt(
	h: NonNullable<AdaptDto["health"]>,
	checkins: boolean,
): number | null {
	const all = [
		h.lastSessionAt,
		h.lastActivityAt,
		checkins && h.lastCheckinDate
			? Date.parse(`${h.lastCheckinDate}T12:00:00`)
			: null,
	].filter((x): x is number => x != null && Number.isFinite(x));
	return all.length ? Math.max(...all) : null;
}
