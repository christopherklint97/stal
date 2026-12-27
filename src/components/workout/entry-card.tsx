import { Link2, MoreHorizontal, Plus } from "lucide-react";
import { EFFORTS, type Effort } from "#/engine/health/profile.ts";
import type { PlannedExercise } from "#/engine/health/session.ts";
import { timedPlanText } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ExerciseSummary, LastPerformance } from "#/lib/api-types.ts";
import type { HoldTimer } from "#/lib/app-store.ts";
import { lastText } from "#/lib/set-view.ts";
import type { EntryRow, SetRow } from "#/lib/sync-ops.ts";
import { cn } from "#/lib/utils.ts";
import { ghostOf, setModeOf } from "#/lib/workout.ts";
import { PrescriptionText } from "../exercise-line.tsx";
import { HowToName } from "../how-to.tsx";
import { SourceTag } from "../source.tsx";
import { Chip } from "../ui.tsx";
import { QuickEffort } from "./quick-effort.tsx";
import { RestControl } from "./rest-control.tsx";
import { SET_GRID, type SetPatch, SetRowView } from "./set-row.tsx";

/** Health & energy logging for one entry (research 05 §6.1): plain words and effort chips. */
export type HealthEntry = {
	bands: string[];
	/** Plain words (the default): no RIR, rest or set-type jargon. */
	plain: boolean;
	/** The planned exercise, for tempo and "each side"; null when it can't be found. */
	planned: PlannedExercise | null;
	onEffort: (effort: Effort | null) => void;
};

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
	onHowTo,
	rest,
	hold,
	health,
	plainEffort = false,
	onRate,
	generalWarmup = false,
}: {
	entry: EntryRow;
	exercise: ExerciseSummary | undefined;
	sets: SetRow[];
	last: LastPerformance | undefined;
	/** Name of the next exercise in the superset round, if any. */
	supersetNext: string | null;
	onSetChange: (setId: string, patch: SetPatch) => void;
	onToggle: (setId: string) => void;
	onSetMenu: (setId: string) => void;
	onAddSet: () => void;
	onMenu: () => void;
	/** Open the exercise's how-to sheet (steps and pictures). */
	onHowTo?: () => void;
	/** Start rest by hand, and change this exercise's rest time. */
	rest: { onStart: () => void; onChange: (seconds: number) => void };
	/** Time a hold or carry; `current` is the one being timed, for any set. */
	hold: {
		current: HoldTimer | null;
		onStart: (setId: string) => void;
		onStop: (setId: string, held: number) => void;
		onCancel: () => void;
	};
	health?: HealthEntry;
	/** No RPE/RIR scale on this entry's sets (src/lib/workout.ts showsEffortScale). */
	plainEffort?: boolean;
	/** Rate the exercise in one tap once its sets are done (strength only: canQuickRate). */
	onRate?: (rir: number, last: number | null) => void;
	/** First exercise with warm-ups, nothing done yet: the general warm-up line. */
	generalWarmup?: boolean;
}) {
	const t = useT();
	const mode = setModeOf(sets, exercise, health != null);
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
						{entry.supersetGroup && !health && (
							<span className="mr-2 inline-flex items-center gap-1 rounded-md bg-muted px-1.5 align-middle font-semibold text-xs">
								<Link2 className="size-3" aria-hidden />
								{entry.supersetGroup}
							</span>
						)}
						{onHowTo ? (
							<HowToName
								name={exercise?.name ?? entry.exerciseId}
								onOpen={onHowTo}
								className="inline-flex align-middle"
							/>
						) : (
							(exercise?.name ?? entry.exerciseId)
						)}
					</h2>
					<p className="text-muted-foreground text-xs">
						{health ? (
							<>
								<HealthPrescription entry={entry} sets={sets} health={health} />
								{" · "}
							</>
						) : mode === "time" ? (
							<TimedPrescription entry={entry} sets={sets} />
						) : (
							entry.targetSets != null &&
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
							)
						)}
						<span className="tabular">
							{done}/{working}
						</span>
					</p>
					{entry.targetReason && (
						<p className="mt-0.5 text-primary-ink text-xs">
							<SourceTag kind="rules" className="mr-1.5" />
							{health
								? (t.health.progress[entry.targetReason] ?? null)
								: entry.targetReason}
						</p>
					)}
					{entry.notes && <p className="mt-1 text-sm">{entry.notes}</p>}
					{generalWarmup && (
						<p className="mt-1 text-muted-foreground text-xs">
							{t.plates.generalWarmup}
						</p>
					)}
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
			<div
				className={cn(
					"mt-1 grid gap-1.5 px-2 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide",
					SET_GRID[mode],
				)}
			>
				<span className="text-center">{t.workout.colSet}</span>
				{mode === "time" ? (
					<span className="text-center">{t.health.logger.colSeconds}</span>
				) : mode === "reps" ? (
					<span className="text-center">{t.workout.colReps}</span>
				) : (
					<>
						<span className="text-center">
							{mode === "band"
								? t.health.logger.colBand
								: mode === "bw"
									? t.workout.colAddedKg
									: "kg"}
						</span>
						<span aria-hidden> </span>
						<span className="text-center">{t.workout.colReps}</span>
					</>
				)}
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
							set={{ ...s, ...ghostOf(entry, sets, s) }}
							index={warm ? 0 : n}
							// Holds show last time's seconds; Health & energy holds keep their own view.
							last={
								prev && !(health && mode === "time")
									? lastText(prev, mode === "time", mode === "bw", t)
									: null
							}
							mode={mode}
							bands={health?.bands}
							plain={plainEffort}
							hold={{
								startsAt:
									hold.current?.setId === s.id ? hold.current.startsAt : null,
								otherSide:
									hold.current?.setId === s.id && hold.current.secondSide,
								onStart: () => hold.onStart(s.id),
								onStop: (held) => hold.onStop(s.id, held),
								onCancel: hold.onCancel,
							}}
							onChange={(patch) => onSetChange(s.id, patch)}
							onToggle={() => onToggle(s.id)}
							onMenu={() => onSetMenu(s.id)}
						/>
					);
				})}
			</ul>
			{onRate && <QuickEffort sets={sets} onRate={onRate} />}
			<div className="flex items-center gap-2 px-2 pt-1">
				<button
					type="button"
					className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl font-semibold text-primary-ink"
					onClick={onAddSet}
				>
					<Plus className="size-5" aria-hidden />
					{t.workout.addSet}
				</button>
				<RestControl seconds={entry.restSeconds} {...rest} />
			</div>
			{health && (
				<fieldset className="px-3 pt-2">
					<legend className="mb-1.5 font-medium text-muted-foreground text-xs">
						{t.health.effort.q}
					</legend>
					<div className="flex flex-wrap gap-1.5">
						{EFFORTS.map((e) => (
							<Chip
								key={e}
								active={entry.effort === e}
								className="min-h-10 px-3"
								onClick={() => health.onEffort(entry.effort === e ? null : e)}
							>
								{t.health.effort[e]}
							</Chip>
						))}
					</div>
				</fieldset>
			)}
			{supersetNext && (
				<p className="px-4 pt-2 pb-1 text-muted-foreground text-xs">
					{health
						? format(t.health.logger.nextIn, { name: supersetNext })
						: `${t.workout.supersetThen} ${supersetNext}`}
				</p>
			)}
		</section>
	);
}

/** A hold or carry outside Health & energy: "3 × 20 s · rest 1:30 · " */
function TimedPrescription({
	entry,
	sets,
}: {
	entry: EntryRow;
	sets: SetRow[];
}) {
	const t = useT();
	const seconds = sets.find((s) => s.targetSeconds != null)?.targetSeconds;
	const n = entry.targetSets ?? sets.length;
	return (
		<span className="tabular">
			{seconds != null && `${timedPlanText(n, seconds)} · `}
			{format(t.common.rest, { time: fmt.clock(entry.restSeconds) })}
			{" · "}
		</span>
	);
}

/** "2 × 8–15 reps · each side · lower slowly (3 s) · stop with 2–3 left in the tank" */
function HealthPrescription({
	entry,
	sets,
	health,
}: {
	entry: EntryRow;
	sets: SetRow[];
	health: HealthEntry;
}) {
	const t = useT();
	const l = t.health.logger;
	const n = entry.targetSets ?? sets.length;
	const seconds = sets.find((s) => s.targetSeconds != null)?.targetSeconds;
	const parts = [
		seconds != null
			? `${n} × ${format(l.hold, { n: seconds })}`
			: entry.targetRepMin != null && entry.targetRepMax != null
				? `${n} × ${format(l.reps, { min: entry.targetRepMin, max: entry.targetRepMax })}`
				: null,
		health.planned?.uni ? l.eachSide : null,
		health.planned?.tempo === "3-1-1"
			? l.slow
			: health.planned?.tempo === "pause"
				? l.pause
				: null,
		health.plain
			? entry.targetRir != null
				? format(l.inTank, { n: inTank(entry.targetRir) })
				: null
			: entry.targetRir != null
				? format(t.common.rir, { n: entry.targetRir })
				: null,
	];
	return <span className="tabular">{parts.filter(Boolean).join(" · ")}</span>;
}

/** Reps in reserve as words: 2.5 → "2–3". */
function inTank(rir: number): string {
	const lo = Math.floor(rir);
	const hi = Math.ceil(rir);
	return lo === hi ? fmt.int(lo) : `${lo}–${hi}`;
}
