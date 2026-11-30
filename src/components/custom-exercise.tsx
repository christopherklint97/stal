import { useEffect, useState } from "react";
import { toast } from "sonner";
import { MUSCLES, type Muscle } from "#/engine/muscles.ts";
import type { LoadType } from "#/engine/settings.ts";
import { useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { ExerciseSummary } from "#/lib/api-types.ts";
import { refresh, updateBoot, useApp } from "#/lib/app-store.ts";
import { Button, Chip, Field, inputClass, Segmented, Sheet } from "./ui.tsx";

const LOAD_TYPES: LoadType[] = [
	"barbell",
	"dumbbell",
	"machine",
	"cable",
	"bodyweight",
	"band",
	"other",
];

/** Create a custom exercise (needs the server: it gets an id there). */
export function CustomExerciseSheet({
	open,
	onOpenChange,
	initialName = "",
	onCreated,
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	initialName?: string;
	onCreated?: (e: ExerciseSummary) => void;
}) {
	const t = useT();
	// Band as a load type only for someone with bands set up (the band picker lists hers).
	const bands = useApp(
		(s) => (s.boot?.health?.profile.equipment.bands.length ?? 0) > 0,
	);
	const [name, setName] = useState(initialName);
	const [loadType, setLoadType] = useState<LoadType>("machine");
	const [mechanic, setMechanic] = useState<"compound" | "isolation">(
		"compound",
	);
	const [primary, setPrimary] = useState<Muscle[]>([]);
	const [saving, setSaving] = useState(false);
	useEffect(() => {
		if (open) setName(initialName);
	}, [open, initialName]);

	const valid = name.trim().length > 0 && primary.length > 0;
	async function save() {
		setSaving(true);
		try {
			const input = {
				name: name.trim(),
				loadType,
				mechanic,
				primary,
				secondary: [],
			};
			const { id } = await api<{ id: string }>("/api/exercises", {
				body: input,
			});
			const created: ExerciseSummary = {
				id,
				name: input.name,
				category: "strength",
				equipment: null,
				loadType,
				mechanic,
				primary,
				secondary: [],
				custom: true,
				archived: false,
			};
			await updateBoot((b) => ({ ...b, exercises: [...b.exercises, created] }));
			void refresh();
			onCreated?.(created);
			onOpenChange(false);
			setPrimary([]);
		} catch {
			toast.error(t.exercises.createFailed);
		} finally {
			setSaving(false);
		}
	}

	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={t.exercises.createCustom}
		>
			<div className="space-y-4">
				<Field label={t.exercises.name}>
					<input
						className={inputClass}
						value={name}
						maxLength={80}
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<fieldset>
					<legend className="mb-2 font-medium text-sm">
						{t.exercises.equipment}
					</legend>
					<div className="flex flex-wrap gap-2">
						{LOAD_TYPES.filter((lt) => lt !== "band" || bands).map((lt) => (
							<Chip
								key={lt}
								active={loadType === lt}
								onClick={() => setLoadType(lt)}
							>
								{t.loadType[lt]}
							</Chip>
						))}
					</div>
				</fieldset>
				<Segmented
					label={t.exercises.mechanic}
					value={mechanic}
					onChange={setMechanic}
					options={[
						{ value: "compound", label: t.exercises.compound },
						{ value: "isolation", label: t.exercises.isolation },
					]}
				/>
				<fieldset>
					<legend className="mb-2 font-medium text-sm">
						{t.exercises.primaryMuscles}
					</legend>
					<div className="flex flex-wrap gap-2">
						{MUSCLES.map((m) => {
							const active = primary.includes(m);
							return (
								<Chip
									key={m}
									active={active}
									disabled={!active && primary.length >= 4}
									onClick={() =>
										setPrimary(
											active ? primary.filter((x) => x !== m) : [...primary, m],
										)
									}
								>
									{t.muscle[m]}
								</Chip>
							);
						})}
					</div>
				</fieldset>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					disabled={!valid || saving}
					onClick={() => void save()}
				>
					{t.common.save}
				</Button>
			</div>
		</Sheet>
	);
}
