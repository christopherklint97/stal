import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	Button,
	buttonClass,
	Card,
	Chip,
	Field,
	inputClass,
	PageHeader,
	Segmented,
	Stepper,
} from "#/components/ui.tsx";
import { GOAL_ORDER, type Goal, WALK_RUN } from "#/engine/run/plan.ts";
import { DEFAULT_LIFT_WEEKDAYS } from "#/engine/run/schedule.ts";
import { useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import type { RunningDto } from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";

export const Route = createFileRoute("/run/setup")({ component: SetupPage });

const READY = ["walk", "squat", "calf", "hop"] as const;

function todayIso() {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function SetupPage() {
	const t = useT();
	const navigate = useNavigate();
	const { data } = useFetch<RunningDto>("/api/running");
	const days = useApp((s) => s.boot?.programme?.daysPerWeek ?? 3);
	// With a programme its lifting days are the only ones: shown here, moved from Today.
	const programmeDays = useApp((s) =>
		s.boot?.health ? null : (s.boot?.programme?.schedule?.weekdays ?? null),
	);
	// Health & energy: her strength days are the lifting days, her other days the run days.
	const health = useApp((s) => s.boot?.health ?? null);
	const healthLift = health
		? [
				...new Set(
					health.queue.filter((q) => q.kind === "strength").map((q) => q.day),
				),
			].sort()
		: null;
	const plan = data?.plan ?? null;
	const [goal, setGoal] = useState<Goal>("5k");
	const [race, setRace] = useState("");
	const [phase, setPhase] = useState<"walk_run" | "continuous">("walk_run");
	const [step, setStep] = useState(0);
	const [ready, setReady] = useState<Record<string, boolean>>({});
	const [baseline, setBaseline] = useState(0);
	const [hrMax, setHrMax] = useState("");
	const [liftDays, setLiftDays] = useState<number[] | null>(null);
	const [runDays, setRunDays] = useState<number[]>(() =>
		health && healthLift
			? health.profile.days.filter((d) => !healthLift.includes(d))
			: [],
	);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!plan) return;
		setGoal(plan.goal);
		setRace(plan.raceDate ?? "");
		setBaseline(plan.config.painBaseline);
		setHrMax(plan.config.hrMax ? String(plan.config.hrMax) : "");
		setLiftDays(plan.config.liftWeekdays);
		setRunDays(plan.config.runWeekdays);
	}, [plan]);

	const lift =
		programmeDays ??
		liftDays ??
		healthLift ??
		DEFAULT_LIFT_WEEKDAYS[days] ??
		DEFAULT_LIFT_WEEKDAYS[3];
	const allReady = READY.every((k) => ready[k]);
	const hr = hrMax.trim() ? Math.round(Number(hrMax)) : null;
	const hrOk = hr == null || (hr >= 120 && hr <= 230);
	const toggle = (list: number[], d: number) =>
		list.includes(d) ? list.filter((x) => x !== d) : [...list, d].sort();

	async function submit() {
		setBusy(true);
		try {
			if (plan)
				await api("/api/running/settings", {
					method: "PUT",
					body: {
						goal,
						raceDate: race || null,
						painBaseline: baseline,
						hrMax: hr,
						liftWeekdays: programmeDays ? undefined : lift,
						runWeekdays: runDays,
					},
				});
			else
				await api("/api/running/plan", {
					body: {
						goal,
						startDate: todayIso(),
						raceDate: race || null,
						startPhase: phase,
						startStep: phase === "walk_run" ? step : 0,
						painBaseline: baseline,
						hrMax: hr,
						liftWeekdays: programmeDays
							? undefined
							: (liftDays ?? healthLift ?? undefined),
						runWeekdays: runDays,
						ready: true,
					},
				});
			toast.success(t.run.setup.saved);
			await navigate({ to: "/run" });
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}

	async function archive() {
		setBusy(true);
		try {
			await api("/api/running/plan/archive", { body: {} });
			toast.success(t.run.setup.archived);
			await navigate({ to: "/run" });
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<PageHeader
				title={plan ? t.run.settings : t.run.setup.title}
				action={
					<Link
						to="/run"
						aria-label={t.run.title}
						className={buttonClass("ghost", "sm", "size-11 px-0")}
					>
						<ChevronLeft className="size-5" aria-hidden />
					</Link>
				}
			/>
			<div className="space-y-5 px-4 pb-8">
				<fieldset className="space-y-2">
					<legend className="mb-2 font-medium text-sm">
						{t.run.setup.goal}
					</legend>
					{GOAL_ORDER.map((g) => (
						<button
							key={g}
							type="button"
							aria-pressed={goal === g}
							onClick={() => setGoal(g)}
							className={cn(
								"block min-h-14 w-full rounded-2xl border px-4 py-2.5 text-left",
								goal === g ? "border-primary bg-muted" : "bg-card",
							)}
						>
							<span className="block font-semibold">{t.run.goal[g]}</span>
							<span className="block text-muted-foreground text-xs">
								{t.run.goalHint[g]}
							</span>
						</button>
					))}
				</fieldset>
				<Field label={t.run.setup.race} hint={t.run.setup.raceHint}>
					<input
						type="date"
						className={inputClass}
						value={race}
						min={todayIso()}
						onChange={(e) => setRace(e.target.value)}
					/>
				</Field>

				{!plan && (
					<>
						<fieldset className="space-y-3">
							<legend className="mb-2 font-medium text-sm">
								{t.run.setup.start}
							</legend>
							<Segmented
								label={t.run.setup.start}
								value={phase}
								onChange={setPhase}
								options={[
									{ value: "walk_run", label: t.run.setup.startWalkRun },
									{ value: "continuous", label: t.run.setup.startContinuous },
								]}
							/>
							{phase === "walk_run" && (
								<div>
									<p className="mb-1.5 font-medium text-sm">
										{t.run.setup.startStep}
									</p>
									<Stepper
										label={t.run.setup.startStep}
										value={step + 1}
										step={1}
										min={1}
										max={WALK_RUN.length}
										decimals={0}
										onChange={(v) => setStep(v - 1)}
									/>
									<p className="mt-1 text-muted-foreground text-xs">
										{`${WALK_RUN[step][2]} × ${WALK_RUN[step][0]} min run / ${WALK_RUN[step][1]} min walk`}
									</p>
								</div>
							)}
						</fieldset>
						<Card className="space-y-3">
							<h2 className="font-semibold">{t.run.setup.readyTitle}</h2>
							<p className="text-muted-foreground text-sm">
								{t.run.setup.readyBody}
							</p>
							{READY.map((k) => (
								<label
									key={k}
									className="flex min-h-11 items-center gap-3 text-sm"
								>
									<input
										type="checkbox"
										className="size-5 accent-[var(--primary)]"
										checked={Boolean(ready[k])}
										onChange={(e) =>
											setReady({ ...ready, [k]: e.target.checked })
										}
									/>
									{t.run.setup.ready[k]}
								</label>
							))}
							{!allReady && (
								<p className="text-muted-foreground text-xs">
									{t.run.setup.notReady}
								</p>
							)}
						</Card>
					</>
				)}

				<div>
					<p className="mb-1.5 font-medium text-sm">{t.run.setup.baseline}</p>
					<Stepper
						label={t.run.setup.baseline}
						value={baseline}
						step={1}
						min={0}
						max={10}
						decimals={0}
						onChange={setBaseline}
					/>
					<p className="mt-1 text-muted-foreground text-xs">
						{t.run.setup.baselineHint}
					</p>
				</div>
				<Field label={t.run.setup.hrMax} hint={t.run.setup.hrMaxHint}>
					<input
						inputMode="numeric"
						className={cn(inputClass, !hrOk && "border-destructive")}
						value={hrMax}
						onChange={(e) => setHrMax(e.target.value.replace(/\D/g, ""))}
					/>
				</Field>
				<fieldset>
					<legend className="mb-2 font-medium text-sm">
						{t.run.setup.liftDays}
					</legend>
					<div className="grid grid-cols-7 gap-1">
						{t.run.weekday.map((w, d) => (
							<Chip
								key={w}
								className="px-0"
								active={lift.includes(d)}
								disabled={programmeDays != null}
								onClick={() => setLiftDays(toggle(lift, d))}
							>
								{w}
							</Chip>
						))}
					</div>
					{programmeDays && (
						<p className="mt-1.5 text-muted-foreground text-xs">
							{t.run.setup.liftDaysProgramme}{" "}
							<Link to="/" className="font-medium text-primary-ink underline">
								{t.run.setup.liftDaysChange}
							</Link>
						</p>
					)}
				</fieldset>
				<fieldset>
					<legend className="mb-2 font-medium text-sm">
						{t.run.setup.runDays}
					</legend>
					<div className="grid grid-cols-7 gap-1">
						{t.run.weekday.map((w, d) => (
							<Chip
								key={w}
								className="px-0"
								active={runDays.includes(d)}
								onClick={() => setRunDays(toggle(runDays, d))}
							>
								{w}
							</Chip>
						))}
					</div>
					<p className="mt-1.5 text-muted-foreground text-xs">
						{t.run.setup.runDaysHint}
					</p>
				</fieldset>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					disabled={busy || !hrOk || (!plan && !allReady)}
					onClick={submit}
				>
					{plan ? t.run.setup.save : t.run.setup.create}
				</Button>
				{plan && (
					<Button
						variant="danger"
						className="w-full"
						disabled={busy}
						onClick={archive}
					>
						{t.run.setup.archive}
					</Button>
				)}
			</div>
		</>
	);
}
