import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Link2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PrescriptionText } from "#/components/exercise-line.tsx";
import {
	Button,
	Card,
	Field,
	inputClass,
	PageHeader,
	Stepper,
} from "#/components/ui.tsx";
import { ExercisePicker } from "#/components/workout/exercise-picker.tsx";
import { fmt, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { RoutineExerciseDto } from "#/lib/api-types.ts";
import { getState, refresh, useApp } from "#/lib/app-store.ts";
import { useExerciseMap } from "#/lib/hooks.ts";

export const Route = createFileRoute("/routines/$id")({
	component: RoutineEditor,
});

type Row = Omit<RoutineExerciseDto, "id" | "position"> & { key: string };

const LETTERS = "ABCDEFGH";

/** Superset letters follow the order on screen: each linked run gets A, B, C...; a run of one is no superset. */
function relabel(rows: Row[]): Row[] {
	let n = -1;
	return rows.map((r, i) => {
		const g = r.supersetGroup;
		if (!g) return r;
		const withPrev = i > 0 && rows[i - 1].supersetGroup === g;
		const withNext = rows[i + 1]?.supersetGroup === g;
		if (!withPrev && !withNext) return { ...r, supersetGroup: null };
		if (!withPrev) n++;
		return { ...r, supersetGroup: LETTERS[n % LETTERS.length] };
	});
}

/** Link exercise i with the next one, or split the superset between them. */
function toggleLink(rows: Row[], i: number): Row[] {
	const next = rows.map((r) => ({ ...r }));
	const g = next[i].supersetGroup;
	if (g != null && next[i + 1]?.supersetGroup === g) {
		for (let j = i + 1; j < next.length && next[j].supersetGroup === g; j++)
			next[j].supersetGroup = `${g}'`;
	} else {
		const joined = g ?? `link-${i}`;
		next[i].supersetGroup = joined;
		const h = next[i + 1].supersetGroup;
		for (
			let j = i + 1;
			j < next.length &&
			(j === i + 1 || (h != null && next[j].supersetGroup === h));
			j++
		)
			next[j].supersetGroup = joined;
	}
	return relabel(next);
}

function RoutineEditor() {
	const { id } = Route.useParams();
	const t = useT();
	const navigate = useNavigate();
	const exercises = useExerciseMap();
	const settings = useApp((s) => s.boot?.settings);
	const existing = useApp((s) => s.boot?.routines.find((r) => r.id === id));
	const [name, setName] = useState(existing?.name ?? "");
	const [rows, setRows] = useState<Row[]>(() =>
		(existing?.exercises ?? []).map(({ id: key, position: _p, ...rest }) => ({
			...rest,
			key,
		})),
	);
	const [picking, setPicking] = useState(false);
	const [saving, setSaving] = useState(false);
	const isNew = id === "new";

	const update = (i: number, patch: Partial<Row>) =>
		setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
	const move = (i: number, d: -1 | 1) => {
		const j = i + d;
		if (j < 0 || j >= rows.length) return;
		const next = [...rows];
		[next[i], next[j]] = [next[j], next[i]];
		setRows(relabel(next));
	};
	async function save() {
		setSaving(true);
		try {
			const body = {
				id: isNew ? undefined : id,
				name: name.trim(),
				notes: existing?.notes ?? "",
				exercises: rows.map(({ key: _k, ...r }) => ({
					...r,
					repMax: Math.max(r.repMin, r.repMax),
				})),
			};
			await api<{ id: string }>("/api/routines", { body });
			await refresh();
			await navigate({ to: "/routines" });
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setSaving(false);
		}
	}

	async function archive() {
		if (!window.confirm(t.routines.deleteConfirm)) return;
		try {
			await api(`/api/routines/${id}/archive`, { body: {} });
			await refresh();
			await navigate({ to: "/routines" });
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	if (!isNew && !existing) return <PageHeader title={t.common.notFound} />;

	return (
		<>
			<PageHeader title={isNew ? t.routines.new : t.routines.edit} />
			<div className="space-y-3 px-4 pb-6">
				<Field label={t.routines.name}>
					<input
						className={inputClass}
						value={name}
						maxLength={80}
						onChange={(e) => setName(e.target.value)}
						placeholder={t.routines.namePlaceholder}
					/>
				</Field>
				{rows.map((r, i) => {
					const linkedNext =
						r.supersetGroup != null &&
						r.supersetGroup === rows[i + 1]?.supersetGroup;
					return (
						<div key={r.key}>
							<Card className="space-y-3">
								<div className="flex items-start gap-2">
									<p className="min-w-0 flex-1 font-semibold">
										{r.supersetGroup && (
											<span className="mr-2 rounded bg-muted px-1.5 text-xs">
												{r.supersetGroup}
											</span>
										)}
										{exercises.get(r.exerciseId)?.name ?? r.exerciseId}
									</p>
									<button
										type="button"
										aria-label={t.routines.moveUp}
										className="flex size-10 items-center justify-center rounded-lg bg-muted disabled:opacity-40"
										disabled={i === 0}
										onClick={() => move(i, -1)}
									>
										<ArrowUp className="size-4" aria-hidden />
									</button>
									<button
										type="button"
										aria-label={t.routines.moveDown}
										className="flex size-10 items-center justify-center rounded-lg bg-muted disabled:opacity-40"
										disabled={i === rows.length - 1}
										onClick={() => move(i, 1)}
									>
										<ArrowDown className="size-4" aria-hidden />
									</button>
									<button
										type="button"
										aria-label={t.routines.remove}
										className="flex size-10 items-center justify-center rounded-lg bg-muted text-destructive"
										onClick={() =>
											setRows(relabel(rows.filter((_, j) => j !== i)))
										}
									>
										<Trash2 className="size-4" aria-hidden />
									</button>
								</div>
								{exercises.get(r.exerciseId)?.timed ? (
									// A hold or carry: sets only. The seconds come from last time
									// (5 s more each time), so there are no reps or RIR to set.
									<div className="space-y-1.5">
										<NumberBox
											label={t.routines.sets}
											value={r.sets}
											min={1}
											max={20}
											onChange={(v) => update(i, { sets: v })}
										/>
										<p className="text-muted-foreground text-xs">
											<PrescriptionText e={r} /> · {t.routines.timedHelp}
										</p>
									</div>
								) : (
									<div className="grid grid-cols-2 gap-3">
										<NumberBox
											label={t.routines.sets}
											value={r.sets}
											min={1}
											max={20}
											onChange={(v) => update(i, { sets: v })}
										/>
										<NumberBox
											label={t.routines.rir}
											value={r.targetRir ?? 2}
											min={0}
											max={5}
											onChange={(v) => update(i, { targetRir: v })}
										/>
										<NumberBox
											label={t.routines.repMin}
											value={r.repMin}
											min={1}
											max={100}
											onChange={(v) => update(i, { repMin: v })}
										/>
										<NumberBox
											label={t.routines.repMax}
											value={r.repMax}
											min={1}
											max={100}
											onChange={(v) => update(i, { repMax: v })}
										/>
									</div>
								)}
								<div>
									<p className="mb-1.5 flex justify-between font-medium text-sm">
										<span>{t.workout.restLabel}</span>
										<span className="tabular text-muted-foreground">
											{fmt.clock(r.restSeconds)}
										</span>
									</p>
									<Stepper
										label={t.workout.restLabel}
										value={r.restSeconds}
										step={15}
										min={0}
										max={600}
										decimals={0}
										suffix="s"
										onChange={(v) => update(i, { restSeconds: v })}
									/>
								</div>
							</Card>
							{i < rows.length - 1 && (
								<div className="flex justify-center py-1">
									<button
										type="button"
										aria-pressed={linkedNext}
										onClick={() => setRows(toggleLink(rows, i))}
										className={`flex min-h-10 items-center gap-1.5 rounded-full px-3 font-semibold text-xs ${linkedNext ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
									>
										<Link2 className="size-4" aria-hidden />
										{linkedNext ? t.routines.superset : t.routines.linkSuperset}
									</button>
								</div>
							)}
						</div>
					);
				})}
				<Button size="lg" className="w-full" onClick={() => setPicking(true)}>
					<Plus className="size-5" aria-hidden />
					{t.workout.addExercise}
				</Button>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					disabled={saving || !name.trim()}
					onClick={() => void save()}
				>
					{t.common.save}
				</Button>
				{!isNew && (
					<Button
						variant="danger"
						className="w-full"
						onClick={() => void archive()}
					>
						{t.routines.delete}
					</Button>
				)}
			</div>
			<ExercisePicker
				open={picking}
				onOpenChange={setPicking}
				title={t.workout.addExercise}
				onPick={(e) => {
					const s = settings ?? getState().boot?.settings;
					const isolation = e.mechanic === "isolation";
					setRows([
						...rows,
						{
							key: crypto.randomUUID(),
							exerciseId: e.id,
							supersetGroup: null,
							sets: 3,
							repMin: isolation ? 10 : 6,
							repMax: isolation ? 15 : 10,
							targetRir: 2,
							targetLoadKg: null,
							restSeconds:
								(isolation ? s?.rest.accessory : s?.rest.secondary) ?? 120,
							warmup: !isolation && !e.timed,
							role: isolation ? "accessory" : "secondary",
							notes: "",
						},
					]);
				}}
			/>
		</>
	);
}

function NumberBox({
	label,
	value,
	min,
	max,
	onChange,
}: {
	label: string;
	value: number;
	min: number;
	max: number;
	onChange: (v: number) => void;
}) {
	return (
		<div>
			<p className="mb-1 font-medium text-muted-foreground text-xs">{label}</p>
			<Stepper
				label={label}
				value={value}
				step={1}
				min={min}
				max={max}
				decimals={0}
				onChange={onChange}
			/>
		</div>
	);
}
