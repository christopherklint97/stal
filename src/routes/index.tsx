import { createFileRoute, Link } from "@tanstack/react-router";
import {
	BarChart3,
	CheckCircle2,
	ChevronRight,
	Circle,
	ClipboardCheck,
	Dumbbell,
	Footprints,
	Play,
	Sparkles,
} from "lucide-react";
import { useState } from "react";
import { AdaptCard } from "#/components/adapt.tsx";
import {
	DeloadBanner,
	PlateauCard,
	ReadinessSheet,
} from "#/components/engine.tsx";
import { PrescriptionText } from "#/components/exercise-line.tsx";
import { GoalPrompt, HealthToday } from "#/components/health.tsx";
import {
	ExtraToday,
	liftWeekOf,
	runDays,
	TodayStatus,
	WeekStrip,
} from "#/components/lift-week.tsx";
import {
	CheckinPrompts,
	dayLabel,
	GateBanner,
	PlannedRunCard,
} from "#/components/run.tsx";
import { SourceTag } from "#/components/source.tsx";
import { SyncStatus } from "#/components/sync-status.tsx";
import {
	Button,
	buttonClass,
	Card,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import type { Prescription } from "#/engine/progression.ts";
import { addedKg, isBodyweightLoad } from "#/engine/settings.ts";
import { useNow } from "#/hooks/use-now.ts";
import { fmt, format, type Messages, useT } from "#/i18n/index.ts";
import type {
	Bootstrap,
	ProgrammeDto,
	RoutineDto,
	RunningDto,
} from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import {
	useExerciseMap,
	useFetch,
	useStartWorkout,
	useUi,
} from "#/lib/hooks.ts";
import { loadText } from "#/lib/set-view.ts";
import {
	ctxFor,
	isTimedIn,
	neverBegun,
	plannedSets,
	timedSets,
} from "#/lib/workout.ts";

export const Route = createFileRoute("/")({ component: Today });

function Today() {
	const t = useT();
	const ready = useApp((s) => s.ready);
	const boot = useApp((s) => s.boot);
	const unfinished = useApp((s) => s.active);
	const ui = useUi();
	const start = useStartWorkout();
	const now = useNow(30_000);
	// A health workout from an earlier day with nothing done in it gives way to today's plan.
	const active =
		boot?.goal === "health" && neverBegun(unfinished, boot.activeSession, now)
			? null
			: unfinished;
	// The run plan, for today's run and the week strip.
	const running = useFetch<RunningDto>(
		ui.running && boot && boot.goal !== "health" ? "/api/running" : null,
	);
	// Routine starts go through the readiness check-in first.
	const [checkFor, setCheckFor] = useState<{
		routine: RoutineDto;
		title: string;
		/** An extra workout on top of the plan: its plan item. */
		planItem?: string;
	} | null>(null);
	const begin = (routine: RoutineDto, title: string, planItem?: string) =>
		setCheckFor({ routine, title, planItem });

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
				{boot.goal === "health" && boot.health ? (
					<HealthToday health={boot.health} canStart={!active} />
				) : (
					<>
						{boot.programme && <DeloadBanner deload={boot.engine.deload} />}
						{boot.programme ? (
							<ProgrammeToday
								boot={boot}
								programme={boot.programme}
								now={now}
								canStart={!active}
								onStart={(r) => begin(r, r.name)}
								onStartExtra={begin}
								running={ui.running ? running.data : null}
								onMoved={running.reload}
							/>
						) : boot.goal == null ? (
							<GoalPrompt />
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
						{ui.running && (
							<RunToday s={running.data} reload={running.reload} />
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
										onClick={() => begin(r, r.name)}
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
					</>
				)}
				{boot.goal !== "health" &&
					boot.engine.plateaus
						.slice(0, 2)
						.map((p) => <PlateauCard key={p.exerciseId} plateau={p} />)}
				{/* Which layer adjusts the plan and when it runs next: the rules after every workout,
				    the AI coach only on request or on Monday mornings. */}
				<AdaptCard now={now} />
				<nav className="grid gap-2 pb-4">
					{boot.engine.coach.pendingDrafts > 0 && (
						<Link to="/coach" className={rowLink}>
							<ClipboardCheck className="size-5 text-primary-ink" aria-hidden />
							<span className="flex-1">
								{format(t.today.pendingDrafts, {
									n: boot.engine.coach.pendingDrafts,
								})}
							</span>
							<ChevronRight className="size-4" aria-hidden />
						</Link>
					)}
					{boot.programme && boot.goal !== "health" && (
						<Link to="/programme" hash="volume" className={rowLink}>
							<BarChart3 className="size-5 text-primary-ink" aria-hidden />
							<span className="flex-1">{t.today.weekVolume}</span>
							<ChevronRight className="size-4" aria-hidden />
						</Link>
					)}
					<Link to="/coach/review" className={rowLink}>
						<Sparkles className="size-5 text-primary-ink" aria-hidden />
						<span className="flex-1">{t.today.weeklyReview}</span>
						<ChevronRight className="size-4" aria-hidden />
					</Link>
				</nav>
			</div>
			<ReadinessSheet
				open={checkFor != null}
				onOpenChange={(o) => !o && setCheckFor(null)}
				onStart={(checkin) => {
					const c = checkFor;
					setCheckFor(null);
					if (c) void start(c.routine, c.title, checkin, c.planItem ?? null);
				}}
			/>
		</>
	);
}

/** Today's run after the lifting (lift first on a shared day), check-ins and the pain gate. */
function RunToday({ s, reload }: { s: RunningDto | null; reload: () => void }) {
	const t = useT();
	if (!s?.plan) return null;
	return (
		<>
			<GateBanner running={s} />
			<CheckinPrompts due={s.checkinsDue} onSaved={reload} />
			{s.todayRun ? (
				<PlannedRunCard
					run={s.todayRun}
					running={s}
					heading={t.run.todayRun}
					onChanged={reload}
				/>
			) : (
				<Link to="/run" className={rowLink}>
					<Footprints className="size-5 text-primary-ink" aria-hidden />
					<span className="min-w-0 flex-1">
						<span className="block">{t.run.noRunToday}</span>
						{s.nextRun?.day != null && (
							<span className="block text-muted-foreground text-xs">
								{format(t.run.nextOn, {
									type: t.run.type[s.nextRun.type].toLowerCase(),
									day: dayLabel(s.nextRun.day, { weekday: "long" }),
								})}
							</span>
						)}
					</span>
					<ChevronRight className="size-4" aria-hidden />
				</Link>
			)}
		</>
	);
}

const rowLink =
	"flex min-h-12 items-center gap-3 rounded-2xl border bg-card px-4 font-medium";

/**
 * "82.5 kg × 8" for the first working set (bodyweight work: "+10 kg × 8" with weight added), or
 * nothing without a load: the reason says the reps.
 */
function ghostText(
	p: Pick<Prescription, "sets">,
	bodyweight: boolean,
	t: Messages,
): string | null {
	const first = p.sets[0];
	if (!first) return null;
	const top = p.sets.reduce<number | null>(
		(m, s) => (s.kg == null ? m : Math.max(m ?? 0, s.kg)),
		null,
	);
	if (top == null || (bodyweight && addedKg(top) == null)) return null;
	return `${loadText(top, bodyweight, t)} × ${first.reps}`;
}

const phaseKey = {
	ramp_in: "rampIn",
	build: "build",
	deload: "deload",
} as const;

function ProgrammeToday({
	boot,
	programme,
	now,
	canStart,
	onStart,
	onStartExtra,
	running,
	onMoved,
}: {
	boot: Bootstrap;
	programme: ProgrammeDto;
	now: number;
	canStart: boolean;
	onStart: (r: ProgrammeDto["sessions"][number]) => void;
	onStartExtra: (r: RoutineDto, title: string, planItem: string) => void;
	running: RunningDto | null;
	onMoved: () => void;
}) {
	const t = useT();
	const exercises = useExerciseMap();
	const [anyway, setAnyway] = useState(false);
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
	// What the logger will prefill, computed the same way (readiness may trim it at start).
	const ctx = ctxFor(boot, next.id, now);
	// The plan's days: done today or a rest day shows that, and the session only on request.
	const liftWeek = liftWeekOf(programme, now);
	const due = liftWeek.today.status === "planned";
	return (
		<>
			{!due && (
				<TodayStatus
					week={liftWeek}
					programme={programme}
					runToday={running?.todayRun != null}
					onTrainAnyway={
						canStart && !anyway && liftWeek.today.status === "rest"
							? () => setAnyway(true)
							: null
					}
				/>
			)}
			{(due || anyway) && (
				<Card>
					<div className="flex items-center justify-between gap-2 text-sm">
						<Link to="/programme" className="font-semibold text-primary-ink">
							{format(t.today.weekOf, { week: next.week, weeks: lastWeek })} ·{" "}
							{week?.reactiveDeload
								? t.today.reactiveDeload
								: week
									? t.phase[phaseKey[week.phase]]
									: ""}
						</Link>
						<span className="text-muted-foreground">
							{format(t.today.dayOf, {
								day: next.day,
								days: programme.daysPerWeek,
							})}
						</span>
					</div>
					<h2 className="mt-2 font-bold text-2xl">{next.name}</h2>
					{programme.shiftDays > 0 && (
						<p className="mt-1 text-muted-foreground text-sm">
							{format(t.today.behind, { n: programme.shiftDays })}
						</p>
					)}
					<ul className="mt-3 space-y-3">
						{next.exercises.map((e) => {
							// A hold or carry: "3 × 30 s" and why, never a load or reps.
							const timed = isTimedIn(ctx, e.exerciseId)
								? timedSets(ctx, e.exerciseId, e.sets)
								: null;
							const planned = timed ? null : plannedSets(ctx, e.exerciseId, e);
							const ghost = planned
								? ghostText(
										{
											sets: planned.sets.map((s) => ({
												kg: s.weightKg,
												reps: s.reps ?? 0,
											})),
										},
										isBodyweightLoad(exercises.get(e.exerciseId)),
										t,
									)
								: null;
							const reason = timed ? timed.text : planned?.prescription.text;
							return (
								<li key={e.id} className="min-w-0">
									<span className="block truncate font-medium">
										{e.supersetGroup && (
											<span className="mr-1.5 rounded bg-muted px-1.5 text-xs">
												{e.supersetGroup}
											</span>
										)}
										{exercises.get(e.exerciseId)?.name ?? e.exerciseId}
									</span>
									<span className="block text-muted-foreground text-sm">
										<PrescriptionText
											e={e}
											seconds={timed?.sets[0]?.seconds ?? null}
										/>
									</span>
									<span className="mt-0.5 block text-sm">
										{ghost && (
											<span className="font-semibold tabular">{ghost} · </span>
										)}
										<span className="text-muted-foreground">{reason}</span>
									</span>
								</li>
							);
						})}
					</ul>
					<p className="mt-3 flex items-center gap-2 text-muted-foreground text-xs">
						<SourceTag kind="rules" />
						{t.adapt.source.loads}
					</p>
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
			)}
			<ExtraToday
				programme={programme}
				today={liftWeek.today.day}
				canStart={canStart}
				onStart={onStartExtra}
			/>
			<WeekStrip
				week={liftWeek}
				programme={programme}
				runs={runDays(running, liftWeek.week)}
				onMoved={onMoved}
			/>
			{/* The programme week's sessions: a programme week, not the calendar week above (they
			    drift apart once a session shifts). */}
			<section
				aria-labelledby="programme-week"
				className="rounded-2xl border bg-card"
			>
				<h2
					id="programme-week"
					className="px-4 pt-3 font-semibold text-muted-foreground text-sm"
				>
					{format(t.today.programmeWeek, { week: next.week, weeks: lastWeek })}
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
