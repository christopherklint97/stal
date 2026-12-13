import { createFileRoute, Link } from "@tanstack/react-router";
import { LineChart as LineIcon, Trophy, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { LineChart } from "#/components/charts.tsx";
import { Button, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { isBodyweightLoad } from "#/engine/settings.ts";
import { formatSeconds, isTimedSet } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { ExerciseDetail } from "#/lib/api-types.ts";
import { refresh } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";
import { setShort } from "#/lib/set-view.ts";

export const Route = createFileRoute("/exercises/$id")({
	component: ExercisePage,
});

function ExercisePage() {
	const { id } = Route.useParams();
	const t = useT();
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
	const chronological = [...sessions]
		.filter((s) => (timed ? s.bestSeconds != null : s.bestE1rm != null))
		.sort((a, b) => a.startedAt - b.startedAt);
	const points = chronological.map((s) => {
		const y = (timed ? s.bestSeconds : s.bestE1rm) as number;
		return {
			x: s.startedAt,
			y,
			xLabel: fmt.date(s.startedAt, { day: "numeric", month: "short" }),
			yLabel: timed
				? formatSeconds(y)
				: `${fmt.kg(Math.round(y * 10) / 10)} kg`,
		};
	});
	const bestHold = timed ? Math.max(0, ...points.map((p) => p.y)) : 0;
	const best = (kind: string) =>
		records.filter((r) => r.kind === kind).sort((a, b) => b.value - a.value)[0];
	const repRecords = records
		.filter((r) => r.kind === "reps")
		.reduce<Map<number, (typeof records)[number]>>((m, r) => {
			const cur = m.get(r.reps ?? 0);
			if (!cur || r.value > cur.value) m.set(r.reps ?? 0, r);
			return m;
		}, new Map());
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
				<Card>
					<h2 className="font-semibold">
						{timed ? t.exercises.holdTitle : t.exercises.e1rmTitle}
					</h2>
					<p className="mb-2 text-muted-foreground text-xs">
						{timed ? t.exercises.holdHelp : t.exercises.e1rmHelp}
					</p>
					{points.length > 0 ? (
						<LineChart
							points={points}
							title={timed ? t.exercises.holdTitle : t.exercises.e1rmTitle}
							tableHeaders={[
								t.history.date,
								timed ? t.exercises.holdTitle : t.prKind.e1rm,
							]}
						/>
					) : (
						<EmptyState
							icon={<LineIcon className="size-8" />}
							title={t.exercises.noDataTitle}
							body={t.exercises.noDataBody}
						/>
					)}
				</Card>
				{timed && bestHold > 0 && (
					<div className="rounded-2xl border bg-card px-2 py-3 text-center">
						<div className="tabular font-bold">{formatSeconds(bestHold)}</div>
						<div className="text-muted-foreground text-xs">
							{t.exercises.holdBest}
						</div>
					</div>
				)}
				{!timed && records.length > 0 && (
					<section
						aria-label={t.exercises.records}
						className="grid grid-cols-3 gap-2"
					>
						{tiles.map(({ label, r, value }) => (
							<div
								key={label}
								className="rounded-2xl border bg-card px-2 py-3 text-center"
							>
								<div className="tabular font-bold">
									{r ? value(r.value) : "–"}
								</div>
								<div className="text-muted-foreground text-xs">{label}</div>
							</div>
						))}
					</section>
				)}
				{!timed && repRecords.size > 0 && (
					<Card>
						<h2 className="flex items-center gap-2 font-semibold">
							<Trophy className="size-4 text-primary-ink" aria-hidden />
							{t.exercises.repRecords}
						</h2>
						<ul className="tabular mt-2 grid grid-cols-3 gap-x-3 gap-y-1 text-sm">
							{[...repRecords.entries()]
								.sort((a, b) => a[0] - b[0])
								.map(([reps, r]) => (
									<li key={reps}>
										<span className="text-muted-foreground">{reps} × </span>
										<span className="font-semibold">{fmt.kg(r.value)}</span>
									</li>
								))}
						</ul>
					</Card>
				)}
				<h2 className="pt-2 font-semibold">{t.exercises.sessions}</h2>
				{sessions.length === 0 && (
					<p className="text-muted-foreground text-sm">
						{t.exercises.noDataBody}
					</p>
				)}
				{sessions.map((s) => (
					<Link
						key={s.sessionId}
						to="/history/$id"
						params={{ id: s.sessionId }}
						className="block rounded-2xl border bg-card p-3"
					>
						<div className="flex justify-between text-sm">
							<span className="font-medium">{fmt.date(s.startedAt)}</span>
							{timed
								? s.bestSeconds != null && (
										<span className="tabular text-muted-foreground">
											{format(t.exercises.holdShort, {
												time: formatSeconds(s.bestSeconds),
											})}
										</span>
									)
								: s.bestE1rm != null && (
										<span className="tabular text-muted-foreground">
											{format(t.exercises.e1rmShort, {
												kg: fmt.kg(Math.round(s.bestE1rm * 10) / 10),
											})}
										</span>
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
