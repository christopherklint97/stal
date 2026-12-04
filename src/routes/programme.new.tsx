import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { plannedSeconds } from "#/components/exercise-line.tsx";
import {
	Button,
	Card,
	Field,
	inputClass,
	PageHeader,
	Segmented,
	Stepper,
} from "#/components/ui.tsx";
import {
	type Baseline,
	type ComebackInput,
	generateComeback,
	MAIN_LIFTS,
	type MainLift,
	sessionGroupSets,
} from "#/engine/comeback.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import { timedPlanText } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import { refresh, useApp } from "#/lib/app-store.ts";
import { useExerciseMap } from "#/lib/hooks.ts";

export const Route = createFileRoute("/programme/new")({
	component: NewProgramme,
});

const today = () => {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type BaselineDraft = { weightKg: string; reps: string; rpe: string };
const emptyDraft: BaselineDraft = { weightKg: "", reps: "", rpe: "" };

function parseBaseline(d: BaselineDraft): Baseline | null {
	const w = Number(d.weightKg.replace(",", "."));
	const r = Number(d.reps);
	const rpe = d.rpe ? Number(d.rpe.replace(",", ".")) : null;
	if (!(w > 0 && w <= 500) || !Number.isInteger(r) || r < 1 || r > 20)
		return null;
	if (rpe != null && !(rpe >= 5 && rpe <= 10)) return null;
	return { weightKg: w, reps: r, rpe };
}

const phaseKey = {
	ramp_in: "rampIn",
	build: "build",
	deload: "deload",
} as const;

function NewProgramme() {
	const t = useT();
	const navigate = useNavigate();
	const settings = useApp((s) => s.boot?.settings ?? DEFAULT_SETTINGS);
	const hasProgramme = useApp((s) => Boolean(s.boot?.programme));
	const exercises = useExerciseMap();
	const lastPerformance = useApp((s) => s.boot?.lastPerformance);
	const [days, setDays] = useState<3 | 4 | 5 | 6>(3);
	const [ramp, setRamp] = useState<2 | 3>(3);
	const [monthsOff, setMonthsOff] = useState(6);
	const [startDate, setStartDate] = useState(today);
	const [drafts, setDrafts] = useState<Record<MainLift, BaselineDraft>>({
		squat: emptyDraft,
		bench: emptyDraft,
		deadlift: emptyDraft,
		ohp: emptyDraft,
	});
	const [saving, setSaving] = useState(false);

	const input: ComebackInput = useMemo(() => {
		const baselines: ComebackInput["baselines"] = {};
		for (const lift of MAIN_LIFTS) {
			const b = parseBaseline(drafts[lift]);
			if (b) baselines[lift] = b;
		}
		return {
			daysPerWeek: days,
			rampWeeks: ramp,
			monthsOff,
			startDate,
			baselines,
		};
	}, [days, ramp, monthsOff, startDate, drafts]);
	const plan = useMemo(
		() => generateComeback(input, settings),
		[input, settings],
	);
	const week1 = plan.weeks[0];

	async function create() {
		if (hasProgramme && !window.confirm(t.programmeNew.replaceConfirm)) return;
		setSaving(true);
		try {
			await api("/api/programme", { body: input });
			await refresh();
			await navigate({ to: "/" });
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setSaving(false);
		}
	}

	return (
		<>
			<PageHeader
				title={t.programmeNew.title}
				subtitle={t.programmeNew.subtitle}
			/>
			<div className="space-y-5 px-4 pb-6">
				<section className="space-y-2">
					<h2 className="font-semibold">{t.programmeNew.days}</h2>
					<Segmented
						label={t.programmeNew.days}
						value={days}
						onChange={setDays}
						options={[3, 4, 5, 6].map((n) => ({
							value: n as 3 | 4 | 5 | 6,
							label: String(n),
						}))}
					/>
					<p className="text-muted-foreground text-xs">
						{t.programmeNew.daysHelp[days]}
					</p>
				</section>
				<section className="space-y-2">
					<h2 className="font-semibold">{t.programmeNew.ramp}</h2>
					<Segmented
						label={t.programmeNew.ramp}
						value={ramp}
						onChange={setRamp}
						options={[
							{ value: 2, label: format(t.programmeNew.weeks, { n: 2 }) },
							{ value: 3, label: format(t.programmeNew.weeks, { n: 3 }) },
						]}
					/>
					<p className="text-muted-foreground text-xs">
						{t.programmeNew.rampHelp}
					</p>
				</section>
				<section className="space-y-2">
					<h2 className="font-semibold">{t.programmeNew.monthsOff}</h2>
					<Stepper
						label={t.programmeNew.monthsOff}
						value={monthsOff}
						step={1}
						min={0}
						max={120}
						decimals={0}
						onChange={setMonthsOff}
					/>
				</section>
				<Field label={t.programmeNew.startDate}>
					<input
						type="date"
						className={inputClass}
						value={startDate}
						onChange={(e) => e.target.value && setStartDate(e.target.value)}
					/>
				</Field>
				<section className="space-y-3">
					<div>
						<h2 className="font-semibold">{t.programmeNew.baselines}</h2>
						<p className="text-muted-foreground text-xs">
							{t.programmeNew.baselinesHelp}
						</p>
					</div>
					{MAIN_LIFTS.map((lift) => {
						const d = drafts[lift];
						const set = (patch: Partial<BaselineDraft>) =>
							setDrafts({ ...drafts, [lift]: { ...d, ...patch } });
						const filled = d.weightKg !== "" || d.reps !== "";
						const invalid = filled && !parseBaseline(d);
						return (
							<fieldset key={lift} className="rounded-2xl border bg-card p-3">
								<legend className="px-1 font-medium text-sm">
									{t.lift[lift]}
								</legend>
								<div className="grid grid-cols-3 gap-2">
									{(
										[
											[
												"weightKg",
												t.programmeNew.weightLabel,
												"decimal",
												"100",
											],
											["reps", t.programmeNew.repsLabel, "numeric", ""],
											[
												"rpe",
												t.programmeNew.rpeLabel,
												"decimal",
												t.programmeNew.optional,
											],
										] as const
									).map(([key, label, mode, hint]) => (
										<label key={key} className="block">
											<span className="mb-1 block font-medium text-muted-foreground text-xs">
												{label}
											</span>
											<input
												aria-label={`${t.lift[lift]} ${label}`}
												placeholder={hint || undefined}
												inputMode={mode}
												className={inputClass}
												value={d[key]}
												onChange={(e) => set({ [key]: e.target.value })}
											/>
										</label>
									))}
								</div>
								{invalid && (
									<p className="mt-1 text-destructive text-xs">
										{t.programmeNew.baselineInvalid}
									</p>
								)}
								{plan.startE1rm[lift] != null && (
									<p className="mt-1 text-muted-foreground text-xs">
										{format(t.programmeNew.startE1rm, {
											kg: fmt.kg(Math.round(plan.startE1rm[lift] ?? 0)),
										})}
									</p>
								)}
							</fieldset>
						);
					})}
				</section>

				<Card>
					<h2 className="font-bold text-lg">{plan.name}</h2>
					<p className="text-muted-foreground text-sm">
						{format(t.programmeNew.previewWeeks, { n: plan.weeks.length })}
					</p>
					<ol className="mt-3 space-y-1 text-sm">
						{plan.weeks.map((w) => {
							// Direct sets per group (the programme page counts the same way).
							const sets: Record<string, number> = {};
							for (const s of w.sessions)
								for (const [g, n] of Object.entries(sessionGroupSets(s)))
									sets[g] = (sets[g] ?? 0) + n;
							return (
								<li key={w.week} className="flex justify-between gap-2">
									<span>
										{format(t.programme.weekTitle, { week: w.week })} ·{" "}
										{t.phase[phaseKey[w.phase]]}
									</span>
									<span className="tabular text-muted-foreground">
										{format(t.programmeNew.chestBackQuads, {
											chest: sets.chest,
											back: sets.back,
											quads: sets.quads,
										})}
									</span>
								</li>
							);
						})}
					</ol>
					<h3 className="mt-4 font-semibold">{t.programmeNew.week1}</h3>
					{week1.sessions.map((s) => (
						<div key={s.day} className="mt-2">
							<p className="font-medium text-sm">{s.title}</p>
							<ul className="text-muted-foreground text-xs">
								{s.exercises.map((e) => (
									<li key={e.exerciseId}>
										{exercises.get(e.exerciseId)?.name ?? e.exerciseId}:{" "}
										{exercises.get(e.exerciseId)?.timed ? (
											// A hold or carry: seconds, never reps or a load.
											timedPlanText(
												e.sets,
												plannedSeconds(
													e.exerciseId,
													lastPerformance?.[e.exerciseId],
												),
											)
										) : (
											<>
												{e.sets} × {e.repMin}–{e.repMax}
												{e.startLoadKg != null
													? ` @ ${fmt.kg(e.startLoadKg)} kg`
													: e.lift
														? ` · ${t.programmeNew.calibrate}`
														: ""}
											</>
										)}
									</li>
								))}
							</ul>
						</div>
					))}
					<details className="mt-4 text-sm">
						<summary className="cursor-pointer font-semibold">
							{t.programme.why}
						</summary>
						<ul className="mt-2 list-disc space-y-1 pl-5">
							{plan.rationale.map((r) => (
								<li key={r}>{r}</li>
							))}
						</ul>
					</details>
				</Card>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					disabled={saving}
					onClick={() => void create()}
				>
					{t.programmeNew.create}
				</Button>
			</div>
		</>
	);
}
