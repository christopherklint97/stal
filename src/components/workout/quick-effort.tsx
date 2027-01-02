import { X } from "lucide-react";
import { useState } from "react";
import { useT } from "#/i18n/index.ts";
import type { SetRow } from "#/lib/sync-ops.ts";
import { QUICK_EFFORT } from "#/lib/workout.ts";
import { Chip } from "../ui.tsx";

/**
 * "How hard was it?" in one tap, once an exercise's working sets are all done (`early`: once the
 * first one is, so an exercise that had to be stopped gets its answer too). It never blocks
 * logging: it can be dismissed, and it only rates sets that have no rating yet. A second tap
 * corrects the sets that still carry the first tap's value and rates any ticked since
 * (src/lib/workout.ts rateEntry); ratings set by hand stay.
 */
export function QuickEffort({
	sets,
	initial = null,
	early = false,
	onRate,
}: {
	/** The exercise's sets (warm-ups are ignored). */
	sets: SetRow[];
	/** An answer given for the whole exercise before sets were rated. */
	initial?: number | null;
	/** Ask from the first done set on: the Health & energy plan reads the answer. */
	early?: boolean;
	/** Rate the unrated sets, and those still at `last` (the previous tap's RIR, if any). */
	onRate: (rir: number, last: number | null) => void;
}) {
	const t = useT();
	const [picked, setPicked] = useState<number | null>(initial);
	const [dismissed, setDismissed] = useState(false);
	const work = sets.filter((s) => s.setType !== "warmup");
	const done = work.filter((s) => s.completedAt != null);
	const unrated = done.filter((s) => s.rir == null && s.rpe == null);
	if (dismissed || done.length === 0) return null;
	if (!early && done.length < work.length) return null;
	if (picked == null && unrated.length === 0) return null;
	// A set ticked after the answer waits for its own: nothing is picked until it has one.
	const waiting = unrated.length > 0 && unrated.length < done.length;
	return (
		<fieldset className="relative mx-2 mt-2 rounded-xl bg-muted/60 px-2.5 pt-2.5 pb-2.5">
			<legend className="float-left mb-1.5 w-full pr-11 font-semibold text-sm">
				{t.workout.quick.q}
			</legend>
			<button
				type="button"
				aria-label={t.workout.quick.dismiss}
				className="absolute top-0 right-0 flex size-11 items-center justify-center rounded-xl text-muted-foreground"
				onClick={() => setDismissed(true)}
			>
				<X className="size-5" aria-hidden />
			</button>
			<div className="clear-left flex flex-wrap gap-1.5">
				{QUICK_EFFORT.map((q) => (
					<Chip
						key={q.key}
						active={!waiting && picked === q.rir}
						className="px-3"
						onClick={() => {
							onRate(q.rir, picked);
							setPicked(q.rir);
						}}
					>
						{t.workout.quick[q.key]}
					</Chip>
				))}
			</div>
			<p className="mt-1.5 text-muted-foreground text-xs">
				{t.workout.quick.help}
			</p>
		</fieldset>
	);
}
