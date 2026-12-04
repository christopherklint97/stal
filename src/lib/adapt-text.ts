// Plain helpers behind "How your plan adapts" (src/components/adapt.tsx, src/routes/adapt.tsx):
// what counts as a change, the deload line and her last adjustment. No React, so tests use them.
import { formatSeconds } from "#/engine/timed.ts";
import { fmt, format, type Messages } from "#/i18n/index.ts";
import type {
	AdaptDto,
	EngineChecks,
	ExerciseDecision,
} from "#/lib/api-types.ts";

/** Exercises whose load, reps or hold time next time differ from what was done. */
export function changedCount(exercises: ExerciseDecision[]): number {
	return exercises.filter(
		(e) =>
			e.next.kg !== e.did.kg ||
			e.next.reps !== e.did.reps ||
			(e.next.seconds ?? null) !== (e.did.seconds ?? null),
	).length;
}

/** A hold or carry in the decision: seconds, never kg × reps. */
export const isTimedDecision = (e: ExerciseDecision): boolean =>
	e.next.mode === "timed" || e.next.seconds != null || e.did.seconds != null;

/**
 * One exercise of "What changed for next time", before → after: "80 kg × 8" → "82.5 kg × 8",
 * or for a hold "25 s" → "30 s".
 */
export function decisionLoads(
	t: Messages,
	e: ExerciseDecision,
): { did: string; next: string } {
	if (isTimedDecision(e)) {
		const secs = (n: number | null | undefined) =>
			n != null ? formatSeconds(n) : "–";
		return { did: secs(e.did.seconds), next: secs(e.next.seconds) };
	}
	const load = (kg: number | null, reps: number | null) =>
		kg != null
			? `${fmt.kg(kg)} kg × ${reps ?? "–"}`
			: format(t.adapt.rules.reps, { n: reps ?? "–" });
	return {
		did: load(e.did.kg, e.did.reps),
		next: load(e.next.kg, e.next.reps),
	};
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
