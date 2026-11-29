import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Circle, Dumbbell, Play, Sparkles } from "lucide-react";
import { PrescriptionText } from "#/components/exercise-line.tsx";
import { SyncStatus } from "#/components/sync-status.tsx";
import {
	Button,
	buttonClass,
	Card,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import { useNow } from "#/hooks/use-now.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ProgrammeDto } from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import { useExerciseMap, useStartWorkout } from "#/lib/hooks.ts";

export const Route = createFileRoute("/")({ component: Today });

function Today() {
	const t = useT();
	const ready = useApp((s) => s.ready);
	const boot = useApp((s) => s.boot);
	const active = useApp((s) => s.active);
	const start = useStartWorkout();
	const now = useNow(30_000);

	if (!ready) return null;
	if (!boot)
		return (
			<EmptyState
				icon={<Dumbbell className="size-8" />}
				title={t.today.firstLoadTitle}
				body={t.today.firstLoadBody}
			/>
		);

	return (
		<>
			<PageHeader
				title={t.today.title}
				subtitle={fmt.date(now, {
					weekday: "long",
					day: "numeric",
					month: "long",
				})}
				action={<SyncStatus />}
			/>
			<div className="space-y-4 px-4">
				{active && (
					<Card className="border-primary">
						<p className="font-semibold text-primary-ink text-sm">
							{t.today.inProgress}
						</p>
						<h2 className="mt-1 font-bold text-xl">{active.session.title}</h2>
						<p className="text-muted-foreground text-sm">
							{format(t.today.startedAgo, {
								time: fmt.duration(now - active.session.startedAt),
							})}
						</p>
						<Link
							to="/workout"
							className={buttonClass("primary", "lg", "mt-4 w-full")}
						>
							<Play className="size-5" aria-hidden />
							{t.today.resume}
						</Link>
					</Card>
				)}
				{boot.programme ? (
					<ProgrammeToday
						programme={boot.programme}
						canStart={!active}
						onStart={(r) => start(r, r.name)}
					/>
				) : (
					<Card className="p-0">
						<EmptyState
							icon={<Sparkles className="size-8" />}
							title={t.today.noProgrammeTitle}
							body={t.today.noProgrammeBody}
						>
							<Link
								to="/programme/new"
								className={buttonClass("primary", "lg")}
							>
								{t.today.setUpProgramme}
							</Link>
						</EmptyState>
					</Card>
				)}
				{!active && (
					<section aria-labelledby="quick-start" className="space-y-2">
						<h2
							id="quick-start"
							className="font-semibold text-muted-foreground text-sm"
						>
							{t.today.quickStart}
						</h2>
						{boot.routines.map((r) => (
							<Button
								key={r.id}
								className="w-full justify-between"
								onClick={() => start(r, r.name)}
							>
								<span className="truncate">{r.name}</span>
								<span className="text-muted-foreground text-sm">
									{format(t.common.exercises, { n: r.exercises.length })}
								</span>
							</Button>
						))}
						<Button
							className="w-full"
							variant="ghost"
							onClick={() => start(null, t.today.emptyWorkoutTitle)}
						>
							{t.today.emptyWorkout}
						</Button>
					</section>
				)}
			</div>
		</>
	);
}

const phaseKey = {
	ramp_in: "rampIn",
	build: "build",
	deload: "deload",
} as const;

function ProgrammeToday({
	programme,
	canStart,
	onStart,
}: {
	programme: ProgrammeDto;
	canStart: boolean;
	onStart: (r: ProgrammeDto["sessions"][number]) => void;
}) {
	const t = useT();
	const exercises = useExerciseMap();
	const next = programme.sessions.find((s) => !s.doneSessionId);
	const lastWeek = programme.weeks.at(-1)?.week ?? 1;
	if (!next)
		return (
			<Card>
				<h2 className="font-bold text-xl">{t.today.programmeDone}</h2>
				<p className="mt-1 text-muted-foreground text-sm">
					{t.today.programmeDoneBody}
				</p>
				<Link
					to="/programme/new"
					className={buttonClass("primary", "md", "mt-4 w-full")}
				>
					{t.today.setUpProgramme}
				</Link>
			</Card>
		);
	const week = programme.weeks.find((w) => w.week === next.week);
	const thisWeek = programme.sessions.filter((s) => s.week === next.week);
	return (
		<>
			<Card>
				<div className="flex items-center justify-between gap-2 text-sm">
					<Link to="/programme" className="font-semibold text-primary-ink">
						{format(t.today.weekOf, { week: next.week, weeks: lastWeek })} ·{" "}
						{week ? t.phase[phaseKey[week.phase]] : ""}
					</Link>
					<span className="text-muted-foreground">
						{format(t.today.dayOf, {
							day: next.day,
							days: programme.daysPerWeek,
						})}
					</span>
				</div>
				<h2 className="mt-2 font-bold text-2xl">{next.name}</h2>
				<ul className="mt-3 space-y-2">
					{next.exercises.map((e) => (
						<li
							key={e.id}
							className="flex items-baseline justify-between gap-3"
						>
							<span className="min-w-0 truncate font-medium">
								{e.supersetGroup && (
									<span className="mr-1.5 rounded bg-muted px-1.5 text-xs">
										{e.supersetGroup}
									</span>
								)}
								{exercises.get(e.exerciseId)?.name ?? e.exerciseId}
							</span>
							<span className="shrink-0 text-muted-foreground text-sm">
								<PrescriptionText e={e} />
							</span>
						</li>
					))}
				</ul>
				{canStart && (
					<Button
						variant="primary"
						size="lg"
						className="mt-4 w-full"
						onClick={() => onStart(next)}
					>
						<Play className="size-5" aria-hidden />
						{t.today.start}
					</Button>
				)}
			</Card>
			<section
				aria-label={t.today.thisWeek}
				className="rounded-2xl border bg-card"
			>
				<h2 className="px-4 pt-3 font-semibold text-muted-foreground text-sm">
					{t.today.thisWeek}
				</h2>
				<ul className="divide-y">
					{thisWeek.map((s) => (
						<li
							key={s.id}
							className="flex min-h-12 items-center gap-3 px-4 py-2"
						>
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
							<span className="flex-1 font-medium">{s.name}</span>
							{s.doneSessionId && (
								<Link
									to="/history/$id"
									params={{ id: s.doneSessionId }}
									className="text-primary-ink text-sm"
								>
									{t.today.view}
								</Link>
							)}
						</li>
					))}
				</ul>
			</section>
		</>
	);
}
