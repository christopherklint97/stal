import { Link } from "@tanstack/react-router";
import { ArrowLeftRight, Flame, LineChart, Trash2 } from "lucide-react";
import { fmt, useT } from "#/i18n/index.ts";
import type { EntryRow } from "#/lib/sync-ops.ts";
import { HarderButton } from "../harder.tsx";
import {
	Button,
	buttonClass,
	Field,
	inputClass,
	Sheet,
	Stepper,
} from "../ui.tsx";

export function EntryMenu({
	entry,
	name,
	open,
	onOpenChange,
	onWarmup,
	onSwap,
	onHarder,
	onChange,
	onRemove,
	noWarmup = false,
}: {
	entry: EntryRow | null;
	/** A hold or carry, or bodyweight alone: no warm-up ramp or plates to offer. */
	noWarmup?: boolean;
	name: string;
	open: boolean;
	onOpenChange: (o: boolean) => void;
	onWarmup: () => void;
	onSwap: () => void;
	/** Health & energy strength slots: one rung up (the sheet checks whether it's allowed). */
	onHarder?: () => void;
	onChange: (patch: Partial<Pick<EntryRow, "notes" | "restSeconds">>) => void;
	onRemove: () => void;
}) {
	const t = useT();
	if (!entry) return null;
	return (
		<Sheet open={open} onOpenChange={onOpenChange} title={name}>
			<div className="space-y-4">
				<div className={noWarmup ? "grid gap-2" : "grid grid-cols-2 gap-2"}>
					{!noWarmup && (
						<Button className="flex-col py-3" onClick={onWarmup}>
							<Flame className="size-5" aria-hidden />
							{t.workout.warmupPlates}
						</Button>
					)}
					<Button className="flex-col py-3" onClick={onSwap}>
						<ArrowLeftRight className="size-5" aria-hidden />
						{t.workout.swap}
					</Button>
				</div>
				{onHarder && <HarderButton onClick={onHarder} />}
				<div>
					<p className="mb-1.5 flex justify-between font-medium text-sm">
						<span>{t.workout.restLabel}</span>
						<span className="tabular text-muted-foreground">
							{fmt.clock(entry.restSeconds)}
						</span>
					</p>
					<Stepper
						label={t.workout.restLabel}
						value={entry.restSeconds}
						step={15}
						min={0}
						max={600}
						decimals={0}
						suffix="s"
						onChange={(v) => onChange({ restSeconds: v })}
					/>
				</div>
				<Field label={t.workout.exerciseNote}>
					<input
						className={inputClass}
						value={entry.notes}
						maxLength={500}
						onChange={(e) => onChange({ notes: e.target.value })}
					/>
				</Field>
				<div className="flex gap-2">
					<Link
						to="/exercises/$id"
						params={{ id: entry.exerciseId }}
						className={buttonClass("secondary", "md", "flex-1")}
					>
						<LineChart className="size-5" aria-hidden />
						{t.workout.history}
					</Link>
					<Button variant="danger" className="flex-1" onClick={onRemove}>
						<Trash2 className="size-5" aria-hidden />
						{t.workout.removeExercise}
					</Button>
				</div>
			</div>
		</Sheet>
	);
}
