import { fmt, format, useT } from "#/i18n/index.ts";
import type { RoutineExerciseDto } from "#/lib/api-types.ts";

/** "3 × 6–8 · RIR 2 · rest 3:00" */
export function PrescriptionText({
	e,
}: {
	e: Pick<
		RoutineExerciseDto,
		"sets" | "repMin" | "repMax" | "targetRir" | "restSeconds"
	>;
}) {
	const t = useT();
	const reps =
		e.repMin === e.repMax ? String(e.repMin) : `${e.repMin}–${e.repMax}`;
	return (
		<span className="tabular">
			{e.sets} × {reps}
			{e.targetRir != null && ` · ${format(t.common.rir, { n: e.targetRir })}`}
			{` · ${format(t.common.rest, { time: fmt.clock(e.restSeconds) })}`}
		</span>
	);
}
