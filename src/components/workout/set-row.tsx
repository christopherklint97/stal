import { Check, Play } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { format, useT } from "#/i18n/index.ts";
import { useExerciseMap } from "#/lib/hooks.ts";
import type { SetRow } from "#/lib/sync-ops.ts";
import { cn } from "#/lib/utils.ts";
import { parseSource } from "#/lib/workout.ts";
import { HoldClock } from "./hold-clock.tsx";
import { NumInput } from "./num-input.tsx";

/**
 * How a set is logged: kg × reps (loaded), reps only (body weight), band × reps, or seconds
 * (holds and carries). Health & energy entries use all four; strength entries use "kg", and
 * "bw" for bodyweight work: kg added × reps, the kg left empty for bodyweight alone.
 */
export type SetMode = "kg" | "bw" | "reps" | "band" | "time";

/** The clock for one timed set. */
export type SetHold = {
	/** When the running clock starts counting; null while it isn't running for this set. */
	startsAt: number | null;
	/** Some set is being timed: no other clock can start. */
	busy: boolean;
	/** One side is done, the other is next. */
	otherSide: boolean;
	onStart: () => void;
	onStop: (held: number) => void;
	onCancel: () => void;
};

export type SetPatch = Partial<
	Pick<SetRow, "weightKg" | "reps" | "band" | "seconds">
>;

/** Grid columns per mode: number · inputs · done. */
export const SET_GRID: Record<SetMode, string> = {
	kg: "grid-cols-[2.75rem_1fr_auto_1fr_3.25rem]",
	bw: "grid-cols-[2.75rem_1fr_auto_1fr_3.25rem]",
	band: "grid-cols-[2.75rem_1fr_auto_1fr_3.25rem]",
	reps: "grid-cols-[2.75rem_1fr_3.25rem]",
	time: "grid-cols-[2.75rem_1fr_3.25rem]",
};

export function SetRowView({
	set,
	index,
	last,
	mode = "kg",
	bands = [],
	plain = false,
	hold,
	onChange,
	onToggle,
	onMenu,
}: {
	set: SetRow;
	/** 1-based number among working sets (warm-ups show a letter). */
	index: number;
	last: string | null;
	mode?: SetMode;
	/** Her bands, light → heavy: the band chip cycles through them. */
	bands?: string[];
	/** Plain words: no RIR/RPE under the set number. */
	plain?: boolean;
	/** Time the set (holds and carries); left out where a workout is only edited. */
	hold?: SetHold;
	onChange: (patch: SetPatch) => void;
	onToggle: () => void;
	onMenu: () => void;
}) {
	const t = useT();
	const exercises = useExerciseMap();
	const done = set.completedAt != null;
	const short = t.setTypeShort[set.setType];
	// Where the ghost weight came from, while it is the ghost (nothing typed, not done).
	const source =
		(mode === "kg" || mode === "bw") &&
		!done &&
		set.weightKg == null &&
		set.targetWeightKg
			? parseSource(set.targetSource)
			: null;
	const lastLine = last && format(t.workout.lastTime, { value: last });
	const sourceLine =
		source == null
			? null
			: source.kind === "estimate"
				? format(t.workout.ghost.estimate, {
						// Catalogue names carry a variant after " - " ("… - Medium Grip"): the
						// reason above has the full name, the hint keeps it short.
						lift: (exercises.get(source.fromId)?.name ?? source.fromId).split(
							" - ",
						)[0],
					})
				: source.kind === "last"
					? last
						? format(t.workout.ghost.lastValue, { value: last })
						: t.workout.ghost.last
					: t.workout.ghost[source.kind];
	const notes = [source?.kind === "last" ? null : lastLine, set.notes].filter(
		Boolean,
	);
	const effort = plain
		? null
		: set.rir != null
			? format(t.common.rir, { n: set.rir })
			: set.rpe != null
				? format(t.common.rpe, { n: set.rpe })
				: null;
	// A done working set without a rating: hint that the number opens the effort menu.
	const effortHint =
		!plain && !effort && done && set.setType !== "warmup"
			? t.workout.effortHint
			: null;
	const reps = (
		<NumInput
			label={format(t.workout.repsOf, { n: index })}
			value={set.reps}
			ghost={set.targetReps}
			decimals={false}
			done={done}
			onChange={(v) => onChange({ reps: v })}
		/>
	);
	const running =
		mode === "time" && !done && hold?.startsAt != null
			? { ...hold, startsAt: hold.startsAt }
			: null;
	// The clock takes the place of these buttons: give the focus back when it is gone.
	const startRef = useRef<HTMLButtonElement>(null);
	const tickRef = useRef<HTMLButtonElement>(null);
	const isRunning = running != null;
	const wasRunning = useRef(isRunning);
	useEffect(() => {
		if (wasRunning.current && !isRunning)
			(startRef.current ?? tickRef.current)?.focus({ preventScroll: true });
		wasRunning.current = isRunning;
	}, [isRunning]);
	const otherSide =
		mode === "time" && !done && !running && hold?.otherSide === true;
	let inputs: ReactNode;
	if (mode === "time")
		inputs = (
			<div className="flex min-w-0 gap-1.5">
				{hold && !done && (
					<button
						type="button"
						aria-label={format(
							otherSide ? t.workout.hold.startOther : t.workout.hold.start,
							{ n: index },
						)}
						ref={startRef}
						disabled={hold.busy}
						onClick={hold.onStart}
						className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-primary-ink disabled:opacity-40"
					>
						<Play className="size-5 fill-current" aria-hidden />
					</button>
				)}
				<NumInput
					label={format(t.health.logger.secondsOf, { n: index })}
					value={set.seconds ?? null}
					ghost={set.targetSeconds ?? null}
					decimals={false}
					done={done}
					onChange={(v) => onChange({ seconds: v })}
				/>
			</div>
		);
	else if (mode === "reps") inputs = reps;
	else if (mode === "band") {
		const at = set.band ? bands.indexOf(set.band) : -1;
		const next = bands.length ? bands[(at + 1) % bands.length] : null;
		inputs = (
			<>
				<button
					type="button"
					aria-label={format(t.health.logger.bandOf, { n: index })}
					disabled={!next}
					onClick={() => next && onChange({ band: next })}
					className={cn(
						"h-12 min-w-0 truncate rounded-xl border bg-background px-1 font-semibold text-sm",
						done && "border-transparent bg-transparent",
					)}
				>
					{bandName(t.health.onboarding.bands, set.band) ?? "–"}
				</button>
				<span className="text-muted-foreground" aria-hidden>
					×
				</span>
				{reps}
			</>
		);
	} else
		inputs = (
			<>
				<NumInput
					label={format(
						mode === "bw" ? t.workout.addedWeightOf : t.workout.weightOf,
						{ n: index },
					)}
					value={set.weightKg}
					ghost={set.targetWeightKg}
					// Bodyweight work: empty reads as bodyweight alone.
					empty={mode === "bw" ? t.workout.bw : undefined}
					done={done}
					onChange={(v) => onChange({ weightKg: v })}
				/>
				<span className="text-muted-foreground" aria-hidden>
					×
				</span>
				{reps}
			</>
		);
	return (
		<li className={cn("rounded-xl px-1 py-1", done && "bg-success-soft")}>
			<div className={cn("grid items-center gap-1.5", SET_GRID[mode])}>
				<button
					type="button"
					onClick={onMenu}
					aria-label={format(t.workout.setOptions, { n: index })}
					className={cn(
						"flex h-12 flex-col items-center justify-center rounded-xl font-bold",
						set.setType === "warmup"
							? "text-muted-foreground"
							: "text-foreground",
					)}
				>
					<span className="leading-none">{short || index}</span>
					{effort && (
						<span className="mt-0.5 font-medium text-[10px] text-muted-foreground leading-none">
							{effort}
						</span>
					)}
					{effortHint && (
						<span className="mt-0.5 rounded-sm border border-dashed px-0.5 font-medium text-[10px] text-primary-ink leading-tight">
							{effortHint}
						</span>
					)}
				</button>
				{running ? (
					<HoldClock
						startsAt={running.startsAt}
						target={set.targetSeconds ?? null}
						index={index}
						onStop={running.onStop}
						onCancel={running.onCancel}
					/>
				) : (
					<>
						{inputs}
						<button
							type="button"
							ref={tickRef}
							onClick={onToggle}
							aria-pressed={done}
							aria-label={
								done
									? format(t.workout.undoSet, { n: index })
									: format(t.workout.completeSet, { n: index })
							}
							className={cn(
								"flex size-12 items-center justify-center justify-self-end rounded-xl transition-colors",
								done
									? "bg-success text-background"
									: "bg-muted text-muted-foreground",
							)}
						>
							<Check className="size-6" strokeWidth={3} aria-hidden />
						</button>
					</>
				)}
			</div>
			{(sourceLine || otherSide || notes.length > 0) && (
				<p className="mt-0.5 truncate pr-14 pl-12 text-muted-foreground text-xs">
					{sourceLine && (
						<span className="font-medium text-primary-ink">{sourceLine}</span>
					)}
					{otherSide && (
						<span className="font-medium text-primary-ink">
							{t.workout.hold.otherSide}
						</span>
					)}
					{(sourceLine || otherSide) && notes.length > 0 && " · "}
					{notes.join(" · ")}
				</p>
			)}
		</li>
	);
}

/** A band's display name: the preset names are translated, her own names shown as typed. */
export function bandName(
	names: Record<string, string>,
	band: string | null | undefined,
): string | null {
	if (!band) return null;
	return names[band] ?? band;
}
