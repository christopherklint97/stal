import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useT } from "#/i18n/index.ts";
import { SET_TYPES, type SetRow, type SetType } from "#/lib/sync-ops.ts";
import { Button, Chip, inputClass, Segmented, Sheet } from "../ui.tsx";

const RPE = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const RIR = [0, 1, 2, 3, 4, 5];

/** Set type, effort (RPE or RIR, both optional), note, delete. */
export function SetMenu({
	set,
	open,
	onOpenChange,
	onChange,
	onDelete,
	plain = false,
}: {
	set: SetRow | null;
	/** Health & energy in plain words: no RPE/RIR scale (effort is a chip per exercise). */
	plain?: boolean;
	open: boolean;
	onOpenChange: (o: boolean) => void;
	onChange: (
		patch: Partial<Pick<SetRow, "setType" | "rpe" | "rir" | "notes">>,
	) => void;
	onDelete: () => void;
}) {
	const t = useT();
	const [scale, setScale] = useState<"rpe" | "rir">(
		set?.rir != null ? "rir" : "rpe",
	);
	if (!set) return null;
	const typeLabel: Record<SetType, string> = t.setType;
	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={t.workout.setMenuTitle}
		>
			<div className="space-y-5">
				<fieldset>
					<legend className="mb-2 font-medium text-sm">
						{t.workout.setTypeLabel}
					</legend>
					<div className="flex flex-wrap gap-2">
						{SET_TYPES.map((type) => (
							<Chip
								key={type}
								active={set.setType === type}
								onClick={() => onChange({ setType: type })}
							>
								{typeLabel[type]}
							</Chip>
						))}
					</div>
				</fieldset>
				{!plain && (
					<fieldset>
						<legend className="mb-2 font-medium text-sm">
							{t.workout.effortLabel}
						</legend>
						<Segmented
							label={t.workout.effortLabel}
							value={scale}
							onChange={setScale}
							options={[
								{ value: "rpe", label: "RPE" },
								{ value: "rir", label: t.workout.rirLong },
							]}
						/>
						<div className="mt-3 flex flex-wrap gap-2">
							{(scale === "rpe" ? RPE : RIR).map((v) => {
								const active = scale === "rpe" ? set.rpe === v : set.rir === v;
								return (
									<Chip
										key={v}
										active={active}
										className="min-w-12"
										onClick={() =>
											onChange(
												scale === "rpe"
													? { rpe: active ? null : v, rir: null }
													: { rir: active ? null : v, rpe: null },
											)
										}
									>
										{v}
									</Chip>
								);
							})}
						</div>
						<p className="mt-2 text-muted-foreground text-xs">
							{t.workout.effortHelp}
						</p>
					</fieldset>
				)}
				<label className="block">
					<span className="mb-1.5 block font-medium text-sm">
						{t.workout.setNote}
					</span>
					<input
						className={inputClass}
						value={set.notes}
						maxLength={200}
						onChange={(e) => onChange({ notes: e.target.value })}
					/>
				</label>
				<div className="flex gap-2">
					<Button variant="danger" className="flex-1" onClick={onDelete}>
						<Trash2 className="size-5" aria-hidden />
						{t.workout.deleteSet}
					</Button>
					<Button
						variant="primary"
						className="flex-1"
						onClick={() => onOpenChange(false)}
					>
						{t.common.done}
					</Button>
				</div>
			</div>
		</Sheet>
	);
}
