import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	CalendarDays,
	ChevronRight,
	Circle,
	CircleCheck,
	Footprints,
	PenLine,
	Settings2,
	Upload,
	WifiOff,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type ActivityDraft, ActivitySheet } from "#/components/health.tsx";
import {
	CheckinPrompts,
	dayLabel,
	GateBanner,
	ManualRunSheet,
	PlannedRunCard,
	RunRow,
	UploadSheet,
} from "#/components/run.tsx";
import {
	Button,
	buttonClass,
	Card,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import { DEFAULT_INTENSITY, runItemId } from "#/engine/health/week.ts";
import { isoOf } from "#/engine/run/days.ts";
import { LEVELS } from "#/engine/run/plan.ts";
import { format, useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import type { RunDto, RunningDto } from "#/lib/api-types.ts";
import { refresh } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";

export const Route = createFileRoute("/run/")({ component: RunPage });

function RunPage() {
	const t = useT();
	const { data, error, reload } = useFetch<RunningDto>("/api/running");
	const [upload, setUpload] = useState(false);
	const [manual, setManual] = useState(false);
	const [walk, setWalk] = useState<ActivityDraft | null>(null);
	if (error && !data)
		return (
			<>
				<PageHeader title={t.run.title} />
				<EmptyState
					icon={<WifiOff className="size-8" />}
					title={t.common.offlineTitle}
					body={t.common.needsConnection}
				>
					<Button onClick={reload}>{t.common.retry}</Button>
				</EmptyState>
			</>
		);
	if (!data) return <PageHeader title={t.run.title} />;
	const s = data;
	const goal = s.plan ? t.run.goal[s.plan.goal] : null;
	const run = s.todayRun ?? s.nextRun;
	return (
		<>
			<PageHeader
				title={t.run.title}
				subtitle={
					goal
						? s.phase === "walk_run"
							? format(t.run.subtitleWalkRun, {
									goal,
									step: s.step + 1,
									steps: s.steps,
								})
							: format(t.run.subtitleContinuous, {
									goal,
									min: s.weeklyMinutes,
								})
						: undefined
				}
				action={
					s.plan ? (
						<Link
							to="/run/setup"
							aria-label={t.run.settings}
							className={buttonClass("ghost", "sm", "size-11 px-0")}
						>
							<Settings2 className="size-5" aria-hidden />
						</Link>
					) : undefined
				}
			/>
			<div className="space-y-4 px-4 pb-6">
				{!s.plan && (
					<Card className="p-0">
						<EmptyState
							icon={<Footprints className="size-8" />}
							title={t.run.noPlanTitle}
							body={t.run.noPlanBody}
						>
							<Link to="/run/setup" className={buttonClass("primary", "lg")}>
								{t.run.setUp}
							</Link>
						</EmptyState>
					</Card>
				)}
				<GateBanner running={s} />
				<CheckinPrompts due={s.checkinsDue} onSaved={reload} />
				{s.plan && run && (
					<PlannedRunCard
						run={run}
						running={s}
						heading={run === s.todayRun ? t.run.todayRun : t.run.nextRun}
						onChanged={reload}
						onWalk={
							s.dayAdjust && s.week
								? (r) =>
										setWalk({
											kind: "brisk_walk",
											minutes: r.minutes,
											intensity: DEFAULT_INTENSITY.brisk_walk,
											// Her Health & energy week counts it in the run's place.
											planItem: `${isoOf(s.week?.start ?? 0)}:${runItemId(r.index)}`,
										})
								: undefined
						}
					/>
				)}
				{s.plan && s.week && <WeekSummary s={s} />}
				{s.plan && <LevelCard s={s} />}
				{s.load.length > 0 && <LoadTable s={s} />}
				{s.strength && <StrengthCard s={s} />}
				<div className="grid grid-cols-2 gap-2">
					<Button onClick={() => setUpload(true)}>
						<Upload className="size-5" aria-hidden />
						{t.run.upload}
					</Button>
					<Button onClick={() => setManual(true)}>
						<PenLine className="size-5" aria-hidden />
						{t.run.manual}
					</Button>
				</div>
				<History first={s.recent} reloadKey={s.recent[0]?.id ?? ""} />
				{s.log.length > 0 && (
					<details className="rounded-2xl border bg-card px-4 py-3">
						<summary className="cursor-pointer font-semibold text-muted-foreground text-sm">
							{t.run.changes}
						</summary>
						<ul className="mt-2 space-y-1.5 text-sm">
							{s.log.map((l, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: log lines can repeat
								<li key={i} className="flex gap-3">
									<span className="tabular w-16 shrink-0 text-muted-foreground">
										{dayLabel(l.day, { day: "numeric", month: "short" })}
									</span>
									<span>{l.text}</span>
								</li>
							))}
						</ul>
					</details>
				)}
				{s.garmin.attribution && (
					<p className="text-center text-muted-foreground text-xs">
						{t.run.detail.attribution}
					</p>
				)}
			</div>
			<UploadSheet open={upload} onOpenChange={setUpload} onDone={reload} />
			<ManualRunSheet open={manual} onOpenChange={setManual} onSaved={reload} />
			<ActivitySheet
				key={walk ? `walk:${walk.planItem}` : "none"}
				draft={walk}
				date={isoOf(s.today)}
				onClose={() => {
					setWalk(null);
					reload();
				}}
			/>
		</>
	);
}

function WeekSummary({ s }: { s: RunningDto }) {
	const t = useT();
	const week = s.week;
	if (!week) return null;
	const hard = week.collisions.filter((c) => c.severity === "hard").length;
	return (
		<Link to="/run/week" className="block rounded-2xl border bg-card px-4 py-3">
			<div className="flex items-center justify-between gap-2">
				<h2 className="font-semibold">{t.run.weekTitle}</h2>
				<span className="flex items-center gap-1 text-primary-ink text-sm">
					<CalendarDays className="size-4" aria-hidden />
					{t.run.weekOpen}
					<ChevronRight className="size-4" aria-hidden />
				</span>
			</div>
			<ol className="mt-3 grid grid-cols-7 gap-1 text-center">
				{week.days.map((d, i) => {
					const runs = d.items.filter((x) => x.kind === "run");
					const lifts = d.items.filter((x) => x.kind === "lift");
					return (
						<li key={d.day} className="space-y-1">
							<span
								className={cn(
									"block text-xs",
									d.day === s.today
										? "font-bold text-primary-ink"
										: "text-muted-foreground",
								)}
							>
								{t.run.weekday[i]}
							</span>
							<span className="flex min-h-10 flex-col items-center justify-start gap-1">
								{lifts.map((l) => (
									<span
										key={l.kind === "lift" ? l.lift.id : ""}
										className="h-1.5 w-6 rounded-full bg-muted-foreground/60"
										title={l.kind === "lift" ? l.lift.name : ""}
									/>
								))}
								{runs.map((r) =>
									r.kind === "run" ? (
										<span
											key={r.run.key}
											className={cn(
												"tabular rounded px-1 font-semibold text-[11px]",
												r.run.blocked
													? "bg-destructive text-white"
													: r.run.done
														? "bg-success-soft text-success"
														: "bg-primary text-primary-foreground",
											)}
										>
											{r.run.minutes}′
										</span>
									) : null,
								)}
							</span>
						</li>
					);
				})}
			</ol>
			<p className="mt-2 text-muted-foreground text-xs">
				{format(t.run.weekTotal, { min: week.total })}
				{s.stepBack && ` · ${t.run.stepBack}`}
				{hard > 0 && ` · ${hard} ${t.run.collision.hard.toLowerCase()}`}
			</p>
			{week.dropped.length > 0 && (
				<p className="mt-1 text-muted-foreground text-xs">
					{format(t.run.dropped, { n: week.dropped.length })}
				</p>
			)}
		</Link>
	);
}

function LevelCard({ s }: { s: RunningDto }) {
	const t = useT();
	const at = LEVELS.indexOf(s.level);
	const goalAt = s.plan ? LEVELS.indexOf(s.plan.goal) : -1;
	const tl = s.timeline;
	return (
		<section
			aria-labelledby="levels-h"
			className="rounded-2xl border bg-card p-4"
		>
			<h2 id="levels-h" className="font-semibold">
				{t.run.levels}
			</h2>
			<ol className="mt-3 flex items-center gap-1">
				{LEVELS.map((l, i) => (
					<li
						key={l}
						className="flex min-w-0 flex-1 flex-col items-center gap-1"
					>
						{i <= at ? (
							<CircleCheck
								className={cn(
									"size-5",
									i === at ? "text-primary-ink" : "text-success",
								)}
								aria-hidden
							/>
						) : (
							<Circle
								className={cn(
									"size-5",
									i === goalAt ? "text-primary-ink" : "text-muted-foreground",
								)}
								aria-hidden
							/>
						)}
						<span
							className={cn(
								"truncate text-[11px]",
								i === at || i === goalAt
									? "font-bold"
									: "text-muted-foreground",
							)}
						>
							{t.run.level[l]}
						</span>
					</li>
				))}
			</ol>
			{s.phase === "walk_run" && (
				<ol className="mt-4 flex gap-0.5" aria-label={t.run.level.walk_run}>
					{s.ladder.map((st, i) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: ladder steps are positional
							key={i}
							title={`${st[2]} × ${st[0]}′ run / ${st[1]}′ walk`}
							className={cn(
								"h-2 flex-1 rounded-full",
								i < s.step
									? "bg-success"
									: i === s.step
										? "bg-primary"
										: "bg-muted",
							)}
						/>
					))}
				</ol>
			)}
			{tl && (
				<div className="mt-4 space-y-1 text-sm">
					<h3 className="font-semibold">{t.run.timeline}</h3>
					<p className="text-muted-foreground">
						{format(t.run.timelineBody, {
							weeks: tl.earliestWeeks,
							date: dayLabel(tl.earliestDay, {
								day: "numeric",
								month: "short",
								year: "numeric",
							}),
							min: tl.researchWeeks[0],
							max: tl.researchWeeks[1],
						})}
					</p>
					{s.plan?.raceDate && (
						<p
							className={cn(
								"font-medium",
								tl.raceOk === false && "text-destructive",
							)}
						>
							{tl.raceOk === false
								? format(t.run.raceTooSoon, {
										date: s.plan.raceDate,
										earliest: dayLabel(tl.raceEarliestDay, {
											day: "numeric",
											month: "short",
											year: "numeric",
										}),
									})
								: format(t.run.raceOk, { date: s.plan.raceDate })}
						</p>
					)}
				</div>
			)}
		</section>
	);
}

function LoadTable({ s }: { s: RunningDto }) {
	const t = useT();
	const max = Math.max(1, ...s.load.map((w) => w.runMinutes));
	const maxLegs = Math.max(1, ...s.load.map((w) => w.legSets));
	return (
		<section
			aria-labelledby="load-h"
			className="rounded-2xl border bg-card p-4"
		>
			<h2 id="load-h" className="font-semibold">
				{t.run.load}
			</h2>
			<p className="text-muted-foreground text-xs">{t.run.loadBody}</p>
			<table className="mt-3 w-full text-sm">
				<thead>
					<tr className="text-left text-muted-foreground text-xs">
						<th className="pb-1 font-medium">{t.run.loadWeek}</th>
						<th className="pb-1 font-medium">{t.run.loadRun}</th>
						<th className="pb-1 font-medium">{t.run.loadLegs}</th>
					</tr>
				</thead>
				<tbody>
					{s.load.map((w) => (
						<tr key={w.start}>
							<td className="tabular w-16 py-1 text-muted-foreground">
								{dayLabel(w.start, { day: "numeric", month: "short" })}
							</td>
							<td className="py-1 pr-3">
								<div className="flex items-center gap-2">
									<span
										className="h-2.5 rounded-full bg-primary"
										style={{ width: `${(w.runMinutes / max) * 40}%` }}
									/>
									<span className="tabular whitespace-nowrap text-xs">
										{w.runMinutes}′{w.runKm > 0 ? ` · ${w.runKm} km` : ""}
									</span>
								</div>
							</td>
							<td className="py-1">
								<div className="flex items-center gap-2">
									<span
										className="h-2.5 rounded-full bg-muted-foreground/60"
										style={{ width: `${(w.legSets / maxLegs) * 50}%` }}
									/>
									<span className="tabular text-xs">{w.legSets}</span>
								</div>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</section>
	);
}

function StrengthCard({ s }: { s: RunningDto }) {
	const t = useT();
	const navigate = useNavigate();
	const [busy, setBusy] = useState(false);
	const st = s.strength;
	if (!st) return null;
	async function propose() {
		setBusy(true);
		try {
			const d = await api<{ id: string }>("/api/running/strength", {
				body: {},
			});
			await refresh();
			await navigate({ to: "/coach/drafts/$id", params: { id: d.id } });
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	return (
		<section
			aria-labelledby="strength-h"
			className="rounded-2xl border bg-card p-4"
		>
			<h2 id="strength-h" className="font-semibold">
				{t.run.strength}
			</h2>
			<p className="mt-1 text-muted-foreground text-sm">{t.run.strengthBody}</p>
			<ul className="mt-3 grid grid-cols-1 gap-1.5 text-sm">
				{Object.entries(st.coverage).map(([k, ok]) => (
					<li key={k} className="flex items-center gap-2">
						{ok ? (
							<CircleCheck className="size-4 text-success" aria-hidden />
						) : (
							<Circle className="size-4 text-muted-foreground" aria-hidden />
						)}
						<span className={ok ? "" : "text-muted-foreground"}>
							{t.run.exposure[k as keyof typeof t.run.exposure]}
						</span>
					</li>
				))}
			</ul>
			{st.draftId ? (
				<Link
					to="/coach/drafts/$id"
					params={{ id: st.draftId }}
					className={buttonClass("primary", "md", "mt-3 w-full")}
				>
					{t.run.strengthDraft}
				</Link>
			) : st.missing > 0 ? (
				<Button
					variant="primary"
					className="mt-3 w-full"
					disabled={busy}
					onClick={propose}
				>
					{t.run.strengthAdd}
				</Button>
			) : null}
		</section>
	);
}

function History({ first, reloadKey }: { first: RunDto[]; reloadKey: string }) {
	const t = useT();
	const [more, setMore] = useState<{ key: string; runs: RunDto[] }>({
		key: "",
		runs: [],
	});
	const [busy, setBusy] = useState(false);
	const [end, setEnd] = useState(false);
	const extra = more.key === reloadKey ? more.runs : [];
	const all = [...first, ...extra];
	async function loadMore() {
		const last = all.at(-1);
		if (!last) return;
		setBusy(true);
		try {
			const next = await api<RunDto[]>(`/api/runs?before=${last.startedAt}`);
			if (next.length === 0) setEnd(true);
			setMore({ key: reloadKey, runs: [...extra, ...next] });
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	return (
		<section aria-labelledby="runs-h" className="rounded-2xl border bg-card">
			<h2
				id="runs-h"
				className="px-4 pt-3 font-semibold text-muted-foreground text-sm"
			>
				{t.run.history}
			</h2>
			{all.length === 0 ? (
				<p className="px-4 py-3 text-muted-foreground text-sm">
					{t.run.historyEmpty}
				</p>
			) : (
				<ul className="divide-y">
					{all.map((r) => (
						<li key={r.id}>
							<RunRow run={r} />
						</li>
					))}
				</ul>
			)}
			{all.length >= 10 && !end && (
				<Button
					variant="ghost"
					className="w-full rounded-t-none"
					disabled={busy}
					onClick={loadMore}
				>
					{t.run.more}
				</Button>
			)}
		</section>
	);
}
