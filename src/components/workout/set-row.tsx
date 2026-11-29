import { Check } from "lucide-react";
import { format, useT } from "#/i18n/index.ts";
import type { SetRow } from "#/lib/sync-ops.ts";
import { cn } from "#/lib/utils.ts";
import { NumInput } from "./num-input.tsx";

export const SET_TYPE_SHORT = {
	warmup: "W",
	working: "",
	drop: "D",
	amrap: "A",
	failure: "F",
} as const;

export function SetRowView({
	set,
	index,
	last,
	onChange,
	onToggle,
	onMenu,
}: {
	set: SetRow;
	/** 1-based number among working sets (warm-ups show "W"). */
	index: number;
	last: string | null;
	onChange: (patch: Partial<Pick<SetRow, "weightKg" | "reps">>) => void;
	onToggle: () => void;
	onMenu: () => void;
}) {
	const t = useT();
	const done = set.completedAt != null;
	const short = SET_TYPE_SHORT[set.setType];
	const effort =
		set.rir != null
			? format(t.common.rir, { n: set.rir })
			: set.rpe != null
				? format(t.common.rpe, { n: set.rpe })
				: null;
	return (
		<li className={cn("rounded-xl px-1 py-1", done && "bg-success-soft")}>
			<div className="grid grid-cols-[2.75rem_1fr_auto_1fr_3.25rem] items-center gap-1.5">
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
				</button>
				<NumInput
					label={format(t.workout.weightOf, { n: index })}
					value={set.weightKg}
					ghost={set.targetWeightKg}
					done={done}
					onChange={(v) => onChange({ weightKg: v })}
				/>
				<span className="text-muted-foreground" aria-hidden>
					×
				</span>
				<NumInput
					label={format(t.workout.repsOf, { n: index })}
					value={set.reps}
					ghost={set.targetReps}
					decimals={false}
					done={done}
					onChange={(v) => onChange({ reps: v })}
				/>
				<button
					type="button"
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
			</div>
			{(last || set.notes) && (
				<p className="mt-0.5 truncate pr-14 pl-12 text-muted-foreground text-xs">
					{last && format(t.workout.lastTime, { value: last })}
					{last && set.notes && " · "}
					{set.notes}
				</p>
			)}
		</li>
	);
}
