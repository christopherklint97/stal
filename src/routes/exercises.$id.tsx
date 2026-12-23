import { createFileRoute, Link } from "@tanstack/react-router";
import { Trophy, WifiOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ExerciseChart } from "#/components/exercise-chart.tsx";
import { Button, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { isBodyweightLoad } from "#/engine/settings.ts";
import { formatSeconds, isTimedSet } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { ExerciseDetail } from "#/lib/api-types.ts";
import { refresh, useApp } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";
import { setShort } from "#/lib/set-view.ts";

export const Route = createFileRoute("/exercises/$id")({
	component: ExercisePage,
});

function ExercisePage() {
	const { id } = Route.useParams();
	const t = useT();
	// Health & energy: what was done, without charts, records or estimates.
	const health = useApp((s) => s.boot?.goal) === "health";
	const { data, error, reload } = useFetch<ExerciseDetail>(
		`/api/exercises/${encodeURIComponent(id)}`,
	);
	if (error && !data)
		return (
			<EmptyState
				icon={<WifiOff className="size-8" />}
				title={t.common.offlineTitle}
				body={t.exercises.offline}
			>
				<Button onClick={reload}>{t.common.retry}</Button>
			</EmptyState>
		);
	if (!data) return null;
	const { exercise, sessions, records } = data;
	// Holds and carries: a seconds trend and the best hold, no kg chart, e1RM or records.
	const timed =
		exercise.timed === true ||
		sessions.some((s) => s.sets.some((x) => isTimedSet(x)));
	// Bodyweight work: "BW×10", or "+10×8" with weight added.
	const bodyweight = isBodyweightLoad(exercise);
	const points = data.points;
	const bestHold = timed
		? Math.max(0, ...(points ?? []).map((p) => p.seconds ?? 0))
		: 0;
	const best = (kind: string) =>
		records.filter((r) => r.kind === kind).sort((a, b) => b.value - a.value)[0];
	const repBests = data.repBests ?? [];
	const tiles = [
		{
			label: t.prKind.e1rm,
			r: best("e1rm"),
			value: (v: number) => `${fmt.kg(Math.round(v * 10) / 10)} kg`,
		},
		{
			label: t.prKind.weight,
			r: best("weight"),
			value: (v: number) => `${fmt.kg(v)} kg`,
		},
		{
			label: t.prKind.volume,
			r: best("volume"),
			value: (v: number) => `${fmt.int(v)} kg`,
		},
	];

	async function setArchived(archived: boolean) {
		try {
			await api(`/api/exercises/${encodeURIComponent(id)}/archive`, {
				body: { archived },
			});
			await refresh();
			reload();
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	return (
		<>
			<PageHeader
				title={exercise.name}
				subtitle={exercise.primary
					.map((m) => t.muscle[m as keyof typeof t.muscle] ?? m)
					.join(", ")}
			/>
			<div className="space-y-3 px-4 pb-6">
				{/* An older reply cached on the phone has no points. */}
				{!health && points && (
					<ExerciseChart
						key={id}
						points={points}
						timed={timed}
						bodyweight={bodyweight}
					/>
				)}
				{health && points && points.length > 0 && (
					<p className="text-sm">
						{format(t.stats.exercise.times, { n: points.length })}
					</p>
				)}
				{!health && bestHold > 0 && (
					<div className="rounded-2xl border bg-card px-2 py-3 text-center">
						<div className="tabular font-bold">{formatSeconds(bestHold)}</div>
						<div className="text-muted-foreground text-xs">
							{t.exercises.holdBest}
						</div>
					</div>
				)}
				{!health && !timed && records.length > 0 && (
					<section
						aria-label={t.exercises.records}
						className="grid auto-cols-fr grid-flow-col gap-2"
					>
						{/* High-rep work has no estimated 1RM, so no tile for it either. */}
						{tiles.map(
							({ label, r, value }) =>
								r && (
									<div
										key={label}
										className="rounded-2xl border bg-card px-2 py-3 text-center"
									>
										<div className="tabular font-bold">{value(r.value)}</div>
										<div className="text-muted-foreground text-xs">{label}</div>
									</div>
								),
						)}
					</section>
				)}
				{!health && !timed && repBests.length > 0 && (
					<Card>
						<h2 className="flex items-center gap-2 font-semibold">
							<Trophy className="size-4 text-primary-ink" aria-hidden />
							{t.stats.exercise.repBests}
						</h2>
						<p className="mt-0.5 text-muted-foreground text-xs">
							{t.stats.exercise.repBestsHelp}
						</p>
						<ul className="tabular mt-2 grid grid-cols-2 gap-x-6 text-sm">
							{repBests.map((r) => (
								<li key={r.reps} className="border-t">
									<Link
										to="/history/$id"
										params={{ id: r.sessionId }}
										className="flex min-h-12 items-center justify-between gap-2"
									>
										<span className="text-muted-foreground">
											{format(t.stats.exercise.reps, { n: r.reps })}
										</span>
										<span className="text-right">
											<span className="block font-semibold">
												{bodyweight ? "+" : ""}
												{fmt.kg(r.weightKg)} kg
											</span>
											<span className="block text-muted-foreground text-xs">
												{fmt.date(r.at, {
													day: "numeric",
													month: "short",
													year: "2-digit",
												})}
											</span>
										</span>
									</Link>
								</li>
							))}
						</ul>
					</Card>
				)}
				<RecentWorkouts
					key={`${id}:${sessions[0]?.sessionId}`}
					id={id}
					first={sessions}
					firstMore={data.more ?? false}
					timed={timed}
					bodyweight={bodyweight}
					health={health}
				/>
				{(exercise.instructions.length > 0 || exercise.images.length > 0) && (
					<details className="rounded-2xl border bg-card p-4 text-sm">
						<summary className="cursor-pointer font-semibold">
							{t.exercises.instructions}
						</summary>
						{exercise.images.length > 0 && (
							<div className="mt-2 grid grid-cols-2 gap-2">
								{exercise.images.map((src, i) => (
									<img
										key={src}
										src={src}
										alt={format(t.exercises.picture, {
											name: exercise.name,
											n: i + 1,
											total: exercise.images.length,
										})}
										width={850}
										height={567}
										loading="lazy"
										decoding="async"
										className="aspect-[3/2] w-full rounded-xl border bg-white object-contain"
									/>
								))}
							</div>
						)}
						<ol className="mt-2 list-decimal space-y-1 pl-5">
							{exercise.instructions.map((line) => (
								<li key={line}>{line}</li>
							))}
						</ol>
					</details>
				)}
				<p className="text-muted-foreground text-xs">
					{exercise.custom ? t.exercises.custom : t.exercises.source}
				</p>
				{exercise.custom && (
					<Button
						variant="danger"
						className="w-full"
						onClick={() => void setArchived(!exercise.archived)}
					>
						{exercise.archived ? t.exercises.unarchive : t.exercises.archive}
					</Button>
				)}
			</div>
		</>
	);
}

/** The workouts with the exercise, newest first; older ones a page at a time. */
function RecentWorkouts({
	id,
	first,
	firstMore,
	timed,
	bodyweight,
	health,
}: {
	id: string;
	first: ExerciseDetail["sessions"];
	firstMore: boolean;
	timed: boolean;
	bodyweight: boolean;
	health: boolean;
}) {
	const t = useT();
	const [older, setOlder] = useState<ExerciseDetail["sessions"]>([]);
	const [more, setMore] = useState(firstMore);
	const list = [...first, ...older];
	const best = (s: (typeof list)[number]) =>
		timed
			? s.bestSeconds != null &&
				format(t.exercises.holdShort, { time: formatSeconds(s.bestSeconds) })
			: !bodyweight &&
				s.bestE1rm != null &&
				format(t.exercises.e1rmShort, {
					kg: fmt.kg(Math.round(s.bestE1rm * 10) / 10),
				});

	async function loadOlder() {
		try {
			const page = await api<{
				sessions: ExerciseDetail["sessions"];
				more: boolean;
			}>(
				`/api/exercises/${encodeURIComponent(id)}/sessions?before=${list.at(-1)?.startedAt}`,
			);
			setOlder([...older, ...page.sessions]);
			setMore(page.more);
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	return (
		<>
			<h2 className="pt-2 font-semibold">{t.stats.exercise.recent}</h2>
			{list.length === 0 && (
				<p className="text-muted-foreground text-sm">
					{t.exercises.noDataBody}
				</p>
			)}
			{list.map((s) => (
				<Link
					key={s.sessionId}
					to="/history/$id"
					params={{ id: s.sessionId }}
					className="block rounded-2xl border bg-card p-3"
				>
					<div className="flex justify-between text-sm">
						<span className="font-medium">{fmt.date(s.startedAt)}</span>
						{!health && best(s) && (
							<span className="tabular text-muted-foreground">{best(s)}</span>
						)}
					</div>
					<p className="tabular mt-1 text-muted-foreground text-sm">
						{s.sets
							.map(
								(x) =>
									`${t.setTypeShort[x.setType] ? `${t.setTypeShort[x.setType]} ` : ""}${setShort(x, timed || isTimedSet(x), bodyweight, t)}`,
							)
							.join("  ")}
					</p>
				</Link>
			))}
			{more && (
				<Button
					variant="ghost"
					className="w-full"
					onClick={() => void loadOlder()}
				>
					{t.stats.exercise.older}
				</Button>
			)}
		</>
	);
}
