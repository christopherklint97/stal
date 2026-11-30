import { Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { LOWER_BODY } from "#/engine/muscles.ts";
import { loadStep, plateBreakdown } from "#/engine/plates.ts";
import type { GymSettings } from "#/engine/settings.ts";
import { warmupPlan } from "#/engine/warmup.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ActiveSession, ExerciseSummary } from "#/lib/api-types.ts";
import type { EntryRow } from "#/lib/sync-ops.ts";
import { setsOf } from "#/lib/workout.ts";
import { Button, Sheet, Stepper } from "../ui.tsx";

/** One side of the bar: plates heaviest first, drawn to scale-ish so they read at a glance. */
export function PlateStack({ perSide }: { perSide: number[] }) {
	const t = useT();
	if (perSide.length === 0)
		return (
			<span className="text-muted-foreground text-sm">{t.plates.emptyBar}</span>
		);
	return (
		<span
			className="flex flex-wrap items-center gap-1"
			role="img"
			aria-label={format(t.plates.perSideLabel, {
				plates: perSide.map(fmt.kg).join(", "),
			})}
		>
			{perSide.map((kg, i) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: plates repeat; order is the identity
					key={i}
					className="tabular inline-flex items-center justify-center rounded-md bg-foreground px-1.5 font-bold text-background text-xs"
					style={{ height: `${Math.round(18 + Math.min(kg, 25) * 0.8)}px` }}
				>
					{fmt.kg(kg)}
				</span>
			))}
		</span>
	);
}

/** Warm-up ramp (02 §1.5) and plates per side for an exercise's first working weight. */
export function WarmupSheet({
	open,
	onOpenChange,
	session,
	entry,
	exercise,
	exercises,
	settings,
	e1rmKg,
	onAdd,
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	session: ActiveSession;
	entry: EntryRow | null;
	exercise: ExerciseSummary | undefined;
	exercises: Map<string, ExerciseSummary>;
	settings: GymSettings;
	e1rmKg: number | null;
	onAdd: (sets: { weightKg: number; reps: number }[]) => void;
}) {
	const t = useT();
	const firstWorking = entry
		? setsOf(session, entry.id).find((s) => s.setType !== "warmup")
		: undefined;
	const initial =
		firstWorking?.weightKg ?? firstWorking?.targetWeightKg ?? settings.barKg;
	const reps = firstWorking?.reps ?? firstWorking?.targetReps ?? 5;
	const [target, setTarget] = useState(initial);
	useEffect(() => {
		if (open) setTarget(initial);
	}, [open, initial]);

	const loadType = exercise?.loadType ?? "other";
	const plan = useMemo(() => {
		if (!entry || !exercise) return null;
		const ordered = [...session.entries].sort(
			(a, b) => a.position - b.position,
		);
		const earlier = ordered.filter((e) => e.position < entry.position);
		return warmupPlan(
			{
				workingKg: target,
				workingReps: reps,
				loadType,
				mechanic:
					exercise.mechanic === "isolation"
						? "isolation"
						: exercise.mechanic === "compound"
							? "compound"
							: null,
				lowerBody: exercise.primary.some((m) => LOWER_BODY.has(m)),
				firstOfSession: earlier.length === 0,
				// 02 §1.5 rule 5: a muscle already worked today needs at most one ramp set.
				firstForMuscle: !earlier.some((e) =>
					exercises
						.get(e.exerciseId)
						?.primary.some((m) => exercise.primary.includes(m)),
				),
				e1rmKg,
			},
			settings,
		);
	}, [
		entry,
		exercise,
		exercises,
		session.entries,
		target,
		reps,
		loadType,
		e1rmKg,
		settings,
	]);

	if (!entry || !exercise || !plan) return null;
	const barbell = loadType === "barbell";
	const rows = [
		...plan.sets.map((s) => ({ ...s, working: false })),
		{ weightKg: target, reps, pct: 1, working: true },
	];
	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={t.plates.title}
			description={exercise.name}
		>
			<div className="space-y-4">
				<Stepper
					label={t.plates.workingWeight}
					value={target}
					step={loadStep(loadType, settings)}
					onChange={setTarget}
					suffix="kg"
				/>
				{plan.general && (
					<p className="rounded-xl bg-muted px-3 py-2 text-sm">
						{t.plates.generalWarmup}
					</p>
				)}
				<ol className="divide-y rounded-2xl border">
					{rows.map((r, i) => {
						const plates = barbell
							? plateBreakdown(r.weightKg, settings)
							: null;
						return (
							<li
								// biome-ignore lint/suspicious/noArrayIndexKey: rows are positional (warm-up 1, 2, ...)
								key={`${r.weightKg}-${i}`}
								className="flex items-center gap-3 px-3 py-2.5"
							>
								<span
									className={`w-8 shrink-0 font-bold text-sm ${r.working ? "text-primary-ink" : "text-muted-foreground"}`}
								>
									{r.working ? t.plates.workShort : t.setTypeShort.warmup}
								</span>
								<span className="tabular w-24 shrink-0 font-semibold">
									{fmt.kg(r.weightKg)} × {r.reps}
								</span>
								<span className="min-w-0 flex-1">
									{plates ? (
										<PlateStack perSide={plates.perSide} />
									) : (
										r.pct != null && (
											<span className="text-muted-foreground text-sm">
												{fmt.int(r.pct * 100)} %
											</span>
										)
									)}
									{plates && plates.shortKg > 0 && (
										<span className="block text-destructive text-xs">
											{format(t.plates.short, { kg: fmt.kg(plates.shortKg) })}
										</span>
									)}
								</span>
							</li>
						);
					})}
				</ol>
				{barbell && (
					<p className="text-muted-foreground text-xs">
						{format(t.plates.perSideNote, { bar: fmt.kg(settings.barKg) })}
					</p>
				)}
				{plan.sets.length > 0 ? (
					<Button
						variant="primary"
						size="lg"
						className="w-full"
						onClick={() => {
							onAdd(
								plan.sets.map(({ weightKg, reps }) => ({ weightKg, reps })),
							);
							onOpenChange(false);
						}}
					>
						<Plus className="size-5" aria-hidden />
						{format(t.plates.addWarmups, { n: plan.sets.length })}
					</Button>
				) : (
					<p className="text-center text-muted-foreground text-sm">
						{t.plates.noWarmups}
					</p>
				)}
			</div>
		</Sheet>
	);
}
