import type { Phase } from "#/engine/comeback.ts";
import { heldOf, timedTarget } from "#/engine/timed.ts";
import { useT } from "#/i18n/index.ts";
import type { LastPerformance, RoutineExerciseDto } from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import { useExerciseMap } from "#/lib/hooks.ts";
import { prescriptionText } from "#/lib/set-view.ts";

/**
 * Seconds per set a hold or carry is planned for next time: from the shortest hold last time
 * (src/engine/timed.ts timedTarget), the same number the logger will prefill.
 */
export function plannedSeconds(
	exerciseId: string,
	last: LastPerformance | undefined,
	phase: Phase | null = null,
): number {
	return timedTarget({ exerciseId, held: heldOf(last?.sets ?? []), phase })
		.seconds;
}

/**
 * "3 × 6–8 · RIR 2 · rest 3:00", or for a hold or carry "3 × 30 s · rest 1:00" (no reps or
 * RIR). `seconds` overrides the worked-out hold target when the caller already has it.
 */
export function PrescriptionText({
	e,
	seconds,
	phase = null,
}: {
	e: Pick<
		RoutineExerciseDto,
		"sets" | "repMin" | "repMax" | "targetRir" | "restSeconds"
	> &
		Partial<Pick<RoutineExerciseDto, "exerciseId">>;
	seconds?: number | null;
	phase?: Phase | null;
}) {
	const t = useT();
	const exercises = useExerciseMap();
	const last = useApp((s) =>
		e.exerciseId ? s.boot?.lastPerformance[e.exerciseId] : undefined,
	);
	const timed =
		seconds != null ||
		(e.exerciseId != null && exercises.get(e.exerciseId)?.timed === true);
	const held = timed
		? (seconds ?? plannedSeconds(e.exerciseId as string, last, phase))
		: null;
	return <span className="tabular">{prescriptionText(e, t, held)}</span>;
}
