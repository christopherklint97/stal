import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CheckCircle2, Circle, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { BarChart } from "#/components/charts.tsx";
import { VolumeHeatmap } from "#/components/engine.tsx";
import { PrescriptionText } from "#/components/exercise-line.tsx";
import {
	Button,
	buttonClass,
	Card,
	EmptyState,
	PageHeader,
	Segmented,
} from "#/components/ui.tsx";
import { groupOf } from "#/engine/groups.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { ProgrammeDto } from "#/lib/api-types.ts";
import { refresh, useApp } from "#/lib/app-store.ts";
import { useExerciseMap } from "#/lib/hooks.ts";

export const Route = createFileRoute("/programme/")({
	component: ProgrammePage,
});

const phaseKey = {
	ramp_in: "rampIn",
	build: "build",
	deload: "deload",
} as const;

function ProgrammePage() {
	const t = useT();
	const programme = useApp((s) => s.boot?.programme ?? null);
	if (!programme)
		return (
			<>
				<PageHeader title={t.programme.title} />
				<EmptyState
					icon={<Sparkles className="size-8" />}
					title={t.today.noProgrammeTitle}
					body={t.today.noProgrammeBody}
				>
					<Link to="/programme/new" className={buttonClass("primary", "lg")}>
						{t.today.setUpProgramme}
					</Link>
				</EmptyState>
			</>
		);
	return <ProgrammeView programme={programme} />;
}

function ProgrammeView({ programme }: { programme: ProgrammeDto }) {
	const t = useT();
	const exercises = useExerciseMap();
	const navigate = useNavigate();
	const current =
		programme.sessions.find((s) => !s.doneSessionId)?.week ??
		programme.weeks.at(-1)?.week ??
		1;
	const [week, setWeek] = useState<number>(current);
	const weekSets = (w: number) =>
		programme.sessions
			.filter((s) => s.week === w)
			.reduce((n, s) => n + s.exercises.reduce((m, e) => m + e.sets, 0), 0);
	const sessions = programme.sessions.filter((s) => s.week === week);
	const groups: Record<string, number> = {};
	for (const s of sessions)
		for (const e of s.exercises) {
			const g = groupOf(exercises.get(e.exerciseId)?.primary ?? []);
			if (g) groups[g] = (groups[g] ?? 0) + e.sets;
		}
	const meta = programme.weeks.find((w) => w.week === week);

	async function archive() {
		if (!window.confirm(t.programme.archiveConfirm)) return;
		try {
			await api(`/api/programme/${programme.id}/archive`, { body: {} });
			await refresh();
			await navigate({ to: "/" });
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	return (
		<>
			<PageHeader
				title={programme.name}
				subtitle={format(t.programme.started, {
					date: fmt.date(Date.parse(programme.startDate), {
						day: "numeric",
						month: "short",
					}),
				})}
			/>
			<div className="space-y-4 px-4">
				<Card>
					<h2 className="font-semibold">{t.programme.weeklySets}</h2>
					<p className="mb-3 text-muted-foreground text-xs">
						{t.programme.weeklySetsHelp}
					</p>
					<BarChart
						title={t.programme.weeklySets}
						tableHeaders={[t.programme.week, t.programme.sets]}
						selected={week}
						onSelect={(k) => setWeek(Number(k))}
						bars={programme.weeks.map((w) => ({
							key: w.week,
							label: `${t.programme.weekShort}${w.week}`,
							value: weekSets(w.week),
							valueLabel: String(weekSets(w.week)),
							muted: w.phase !== "build",
						}))}
					/>
					<p className="mt-2 text-muted-foreground text-xs">
						{t.programme.legendNote}
					</p>
				</Card>
				<div id="volume" className="scroll-mt-4">
					<VolumeHeatmap />
				</div>
				<PlannedVsActual programme={programme} />
				{programme.blockAvailable && <NextBlock />}
				<section aria-labelledby="week-h" className="space-y-3">
					<h2 id="week-h" className="font-bold text-lg">
						{format(t.programme.weekTitle, { week })} ·{" "}
						{meta ? t.phase[phaseKey[meta.phase]] : ""}
						{meta?.reactiveDeload ? ` (${t.programme.reactive})` : ""}
						{meta && meta.loadMultiplier !== 1 && (
							<span className="ml-2 font-normal text-muted-foreground text-sm">
								{format(t.programme.loadPct, {
									pct: fmt.int(meta.loadMultiplier * 100),
								})}
							</span>
						)}
					</h2>
					<p className="text-muted-foreground text-sm">
						{Object.entries(groups)
							.sort((a, b) => b[1] - a[1])
							.map(([g, n]) => `${t.group[g as keyof typeof t.group]} ${n}`)
							.join(" · ")}
					</p>
					{sessions.map((s) => (
						<Card key={s.id}>
							<div className="flex items-center gap-2">
								{s.doneSessionId ? (
									<CheckCircle2
										className="size-5 text-success"
										aria-label={t.today.done}
									/>
								) : (
									<Circle
										className="size-5 text-muted-foreground"
										aria-label={t.today.notDone}
									/>
								)}
								<h3 className="flex-1 font-semibold">{s.name}</h3>
								{s.doneSessionId && (
									<Link
										to="/history/$id"
										params={{ id: s.doneSessionId }}
										className="text-primary-ink text-sm"
									>
										{t.today.view}
									</Link>
								)}
							</div>
							<ul className="mt-2 space-y-2 text-sm">
								{s.exercises.map((e) => (
									<li key={e.id}>
										<span className="block truncate">
											{exercises.get(e.exerciseId)?.name ?? e.exerciseId}
										</span>
										<span className="block text-muted-foreground text-xs">
											<PrescriptionText e={e} phase={meta?.phase ?? null} />
										</span>
									</li>
								))}
							</ul>
						</Card>
					))}
				</section>
				<Card>
					<h2 className="font-semibold">{t.programme.why}</h2>
					<ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm">
						{programme.rationale.map((r) => (
							<li key={r}>{r}</li>
						))}
					</ul>
				</Card>
				<div className="flex flex-col gap-2 pb-4">
					<Link to="/programme/new" className={buttonClass("secondary", "md")}>
						{t.programme.newProgramme}
					</Link>
					<Button variant="danger" onClick={() => void archive()}>
						{t.programme.archive}
					</Button>
				</div>
			</div>
		</>
	);
}

function PlannedVsActual({ programme }: { programme: ProgrammeDto }) {
	const t = useT();
	const current = programme.currentWeek ?? programme.weeks.at(-1)?.week ?? 1;
	const rows = programme.progress.filter((p) => p.week <= current);
	return (
		<Card>
			<h2 className="font-semibold">{t.programme.plannedVsActual}</h2>
			<p className="mt-0.5 text-muted-foreground text-xs">
				{t.programme.plannedVsActualHelp}
			</p>
			<table className="mt-3 w-full text-sm">
				<thead className="sr-only">
					<tr>
						<th>{t.programme.week}</th>
						<th>{t.programme.sets}</th>
					</tr>
				</thead>
				<tbody className="divide-y">
					{rows.map((p) => {
						const pct = p.plannedSets
							? Math.min(1, p.doneSets / p.plannedSets)
							: 0;
						return (
							<tr key={p.week}>
								<th
									scope="row"
									className="w-12 py-2 text-left font-semibold tabular"
								>
									{t.programme.weekShort}
									{p.week}
								</th>
								<td className="py-2">
									<div
										className="h-2 overflow-hidden rounded-full bg-muted"
										aria-hidden
									>
										<div
											className="h-full rounded-full bg-primary"
											style={{ width: `${pct * 100}%` }}
										/>
									</div>
								</td>
								<td className="w-28 py-2 pl-3 text-right text-muted-foreground text-xs tabular">
									{format(t.programme.sessionsOf, {
										done: p.doneSessions,
										planned: p.plannedSessions,
									})}
									<br />
									{format(t.programme.setsOf, {
										done: p.doneSets,
										planned: p.plannedSets,
									})}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			{programme.shiftDays > 0 && (
				<p className="mt-2 text-muted-foreground text-xs">
					{format(t.programme.shifted, { n: programme.shiftDays })}
				</p>
			)}
		</Card>
	);
}

function NextBlock() {
	const t = useT();
	const [weeks, setWeeks] = useState(5);
	const [busy, setBusy] = useState(false);
	async function go() {
		setBusy(true);
		try {
			await api("/api/programme/next-block", { body: { weeks } });
			await refresh();
			toast.success(t.programme.nextBlockDone);
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Card className="space-y-3">
			<div>
				<h2 className="font-semibold">{t.programme.nextBlock}</h2>
				<p className="mt-0.5 text-muted-foreground text-xs">
					{t.programme.nextBlockHelp}
				</p>
			</div>
			<Segmented
				label={t.programme.nextBlockWeeks}
				value={weeks}
				options={[4, 5, 6].map((n) => ({
					value: n,
					label: format(t.programmeNew.weeks, { n }),
				}))}
				onChange={setWeeks}
			/>
			<Button
				variant="primary"
				className="w-full"
				disabled={busy}
				onClick={() => void go()}
			>
				{t.programme.nextBlock}
			</Button>
		</Card>
	);
}
