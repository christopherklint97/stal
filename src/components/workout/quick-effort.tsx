import { X } from "lucide-react";
import { useState } from "react";
import { useT } from "#/i18n/index.ts";
import type { SetRow } from "#/lib/sync-ops.ts";
import { QUICK_EFFORT } from "#/lib/workout.ts";
import { Chip } from "../ui.tsx";

/**
 * "How hard was it?" in one tap, once an exercise's working sets are all done. It never blocks
 * logging: it can be dismissed, and it only rates sets that have no rating yet. A second tap
 * corrects the sets the first one rated.
 */
export function QuickEffort({
	sets,
	onRate,
}: {
	/** The exercise's sets (warm-ups are ignored). */
	sets: SetRow[];
	/** Put `rir` on these sets. */
	onRate: (rir: number, setIds: string[]) => void;
}) {
	const t = useT();
	const [batch, setBatch] = useState<string[] | null>(null);
	const [picked, setPicked] = useState<number | null>(null);
	const [dismissed, setDismissed] = useState(false);
	const work = sets.filter((s) => s.setType !== "warmup");
	const done = work.filter((s) => s.completedAt != null);
	const unrated = done.filter((s) => s.rir == null && s.rpe == null);
	if (dismissed || done.length === 0 || done.length < work.length) return null;
	if (batch == null && unrated.length === 0) return null;
	return (
		<fieldset className="relative mx-2 mt-2 rounded-xl bg-muted/60 px-2.5 pt-2.5 pb-2.5">
			<legend className="float-left mb-1.5 w-full pr-10 font-semibold text-sm">
				{t.workout.quick.q}
			</legend>
			<button
				type="button"
				aria-label={t.workout.quick.dismiss}
				className="absolute top-0 right-0 flex size-10 items-center justify-center rounded-xl text-muted-foreground"
				onClick={() => setDismissed(true)}
			>
				<X className="size-5" aria-hidden />
			</button>
			<div className="clear-left flex flex-wrap gap-1.5">
				{QUICK_EFFORT.map((q) => (
					<Chip
						key={q.key}
						active={picked === q.rir}
						className="min-h-10 px-3"
						onClick={() => {
							const ids = batch ?? unrated.map((s) => s.id);
							setBatch(ids);
							setPicked(q.rir);
							onRate(q.rir, ids);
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
