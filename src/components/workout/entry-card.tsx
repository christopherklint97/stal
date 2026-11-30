import { Link2, MoreHorizontal, Plus } from "lucide-react";
import { fmt, useT } from "#/i18n/index.ts";
import type { ExerciseSummary, LastPerformance } from "#/lib/api-types.ts";
import type { EntryRow, SetRow } from "#/lib/sync-ops.ts";
import { PrescriptionText } from "../exercise-line.tsx";
import { SetRowView } from "./set-row.tsx";

const setText = (s: { weightKg: number | null; reps: number | null }) =>
	s.weightKg ? `${fmt.kg(s.weightKg)} × ${s.reps ?? "–"}` : `${s.reps ?? "–"}`;

/** One exercise in the logger: its sets, with last time's numbers alongside. */
export function EntryCard({
	entry,
	exercise,
	sets,
	last,
	supersetNext,
	onSetChange,
	onToggle,
	onSetMenu,
	onAddSet,
	onMenu,
}: {
	entry: EntryRow;
	exercise: ExerciseSummary | undefined;
	sets: SetRow[];
	last: LastPerformance | undefined;
	/** Name of the next exercise in the superset round, if any. */
	supersetNext: string | null;
	onSetChange: (
		setId: string,
		patch: Partial<Pick<SetRow, "weightKg" | "reps">>,
	) => void;
	onToggle: (setId: string) => void;
	onSetMenu: (setId: string) => void;
	onAddSet: () => void;
	onMenu: () => void;
}) {
	const t = useT();
	const lastWorking = (last?.sets ?? []).filter((s) => s.setType !== "warmup");
	const done = sets.filter(
		(s) => s.completedAt != null && s.setType !== "warmup",
	).length;
	const working = sets.filter((s) => s.setType !== "warmup").length;
	let n = 0;
	return (
		<section
			aria-label={exercise?.name}
			className="rounded-2xl border bg-card pb-2"
		>
			<header className="flex items-start gap-2 pt-3 pr-1 pl-4">
				<div className="min-w-0 flex-1">
					<h2 className="font-bold text-lg leading-snug">
						{entry.supersetGroup && (
							<span className="mr-2 inline-flex items-center gap-1 rounded-md bg-muted px-1.5 align-middle font-semibold text-xs">
								<Link2 className="size-3" aria-hidden />
								{entry.supersetGroup}
							</span>
						)}
						{exercise?.name ?? entry.exerciseId}
					</h2>
					<p className="text-muted-foreground text-xs">
						{entry.targetSets != null &&
							entry.targetRepMin != null &&
							entry.targetRepMax != null && (
								<>
									<PrescriptionText
										e={{
											sets: entry.targetSets,
											repMin: entry.targetRepMin,
											repMax: entry.targetRepMax,
											targetRir: entry.targetRir,
											restSeconds: entry.restSeconds,
										}}
									/>
									{" · "}
								</>
							)}
						<span className="tabular">
							{done}/{working}
						</span>
					</p>
					{entry.targetReason && (
						<p className="mt-0.5 text-primary-ink text-xs">
							{entry.targetReason}
						</p>
					)}
					{entry.notes && <p className="mt-1 text-sm">{entry.notes}</p>}
				</div>
				<button
					type="button"
					aria-label={`${t.workout.exerciseOptions}: ${exercise?.name ?? ""}`}
					className="flex size-12 shrink-0 items-center justify-center rounded-xl text-muted-foreground"
					onClick={onMenu}
				>
					<MoreHorizontal className="size-6" aria-hidden />
				</button>
			</header>
			<div className="mt-1 grid grid-cols-[2.75rem_1fr_auto_1fr_3.25rem] gap-1.5 px-2 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide">
				<span className="text-center">{t.workout.colSet}</span>
				<span className="text-center">kg</span>
				<span aria-hidden> </span>
				<span className="text-center">{t.workout.colReps}</span>
				<span className="text-center">{t.workout.colDone}</span>
			</div>
			<ul className="space-y-1 px-1">
				{sets.map((s) => {
					const warm = s.setType === "warmup";
					if (!warm) n++;
					const prev = warm ? undefined : lastWorking[n - 1];
					return (
						<SetRowView
							key={s.id}
							set={s}
							index={warm ? 0 : n}
							last={prev ? setText(prev) : null}
							onChange={(patch) => onSetChange(s.id, patch)}
							onToggle={() => onToggle(s.id)}
							onMenu={() => onSetMenu(s.id)}
						/>
					);
				})}
			</ul>
			<div className="flex items-center gap-2 px-2 pt-1">
				<button
					type="button"
					className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl font-semibold text-primary-ink"
					onClick={onAddSet}
				>
					<Plus className="size-5" aria-hidden />
					{t.workout.addSet}
				</button>
			</div>
			{supersetNext && (
				<p className="px-4 pb-1 text-muted-foreground text-xs">{`${t.workout.supersetThen} ${supersetNext}`}</p>
			)}
		</section>
	);
}
