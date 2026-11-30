import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ChevronLeft,
	Download,
	Trash2,
	TriangleAlert,
	WifiOff,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { LineChart, type LinePoint } from "#/components/charts.tsx";
import {
	CheckinSheet,
	dayLabel,
	GateDot,
	km,
	paceText,
	runPace,
} from "#/components/run.tsx";
import {
	Button,
	buttonClass,
	Card,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { RunCheckinDto, RunDetailDto } from "#/lib/api-types.ts";
import { useFetch } from "#/lib/hooks.ts";

export const Route = createFileRoute("/run/$id")({ component: RunDetail });

function RunDetail() {
	const t = useT();
	const { id } = Route.useParams();
	const navigate = useNavigate();
	const {
		data: r,
		error,
		reload,
	} = useFetch<RunDetailDto>(`/api/runs/${encodeURIComponent(id)}`);
	const [check, setCheck] = useState<RunCheckinDto["kind"] | null>(null);
	const back = (
		<Link
			to="/run"
			aria-label={t.run.title}
			className={buttonClass("ghost", "sm", "size-11 px-0")}
		>
			<ChevronLeft className="size-5" aria-hidden />
		</Link>
	);
	if (error && !r)
		return (
			<>
				<PageHeader title={t.run.detail.title} action={back} />
				<EmptyState
					icon={<WifiOff className="size-8" />}
					title={t.common.offlineTitle}
					body={t.common.needsConnection}
				>
					<Button onClick={reload}>{t.common.retry}</Button>
				</EmptyState>
			</>
		);
	if (!r) return <PageHeader title={t.run.detail.title} action={back} />;

	const pace = runPace(r);
	const stats: [string, string][] = [
		[t.run.detail.distance, km(r.distanceM)],
		[t.run.detail.time, fmt.clock(r.durationS)],
		[t.run.detail.pace, paceText(pace)],
		[t.run.detail.hr, r.avgHr ? `${r.avgHr} bpm` : "–"],
		[t.run.detail.cadence, r.avgCadence ? `${r.avgCadence} spm` : "–"],
		[
			t.run.detail.elevation,
			r.elevationGainM != null ? `${Math.round(r.elevationGainM)} m` : "–",
		],
	];
	const series = r.series;
	const line = (
		values: (number | null)[] | undefined,
		map: (v: number) => number,
		unit: (v: number) => string,
	): LinePoint[] =>
		series && values
			? series.t.flatMap((tt, i) => {
					const v = values[i];
					if (v == null) return [];
					const y = map(v);
					return Number.isFinite(y)
						? [{ x: tt, y, xLabel: fmt.clock(tt), yLabel: unit(y) }]
						: [];
				})
			: [];
	const pacePts = line(
		series?.speed,
		(v) => (v > 0.5 ? 1000 / v / 60 : Number.NaN),
		(y) => paceText(y),
	);
	const hrPts = line(
		series?.hr,
		(v) => v,
		(y) => `${Math.round(y)} bpm`,
	);
	const cadPts = line(
		series?.cadence,
		(v) => v,
		(y) => `${Math.round(y)} spm`,
	);
	const after = r.checkins.find((c) => c.kind === "after_run");
	const morning = r.checkins.find((c) => c.kind === "next_morning");

	async function remove() {
		if (!confirm(t.run.detail.delete)) return;
		try {
			await api(`/api/runs/${encodeURIComponent(id)}`, { method: "DELETE" });
			toast.success(t.run.detail.deleted);
			await navigate({ to: "/run" });
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	return (
		<>
			<PageHeader
				title={r.title || t.run.detail.title}
				subtitle={`${dayLabel(r.day, { weekday: "long", day: "numeric", month: "long" })} · ${fmt.time(r.startedAt)} · ${t.run.source[r.source]}`}
				action={back}
			/>
			<div className="space-y-4 px-4 pb-6">
				{r.spike && (
					<Card className="border-destructive">
						<p className="flex gap-2 text-sm">
							<TriangleAlert
								className="mt-0.5 size-4 shrink-0 text-destructive"
								aria-hidden
							/>
							{format(t.run.detail.spike, {
								pct: r.spike.pct,
								by:
									r.spike.by === "time"
										? t.run.detail.byTime
										: t.run.detail.byDistance,
							})}
						</p>
					</Card>
				)}
				<dl className="grid grid-cols-3 gap-2">
					{stats.map(([k, v]) => (
						<div key={k} className="rounded-2xl border bg-card px-3 py-2">
							<dt className="text-muted-foreground text-xs">{k}</dt>
							<dd className="tabular font-bold text-lg">{v}</dd>
						</div>
					))}
				</dl>

				<section
					aria-labelledby="checks-h"
					className="rounded-2xl border bg-card p-4"
				>
					<div className="flex items-center justify-between">
						<h2 id="checks-h" className="font-semibold">
							{t.run.detail.checkins}
						</h2>
						<span className="flex items-center gap-2 text-sm">
							<GateDot gate={r.gate?.gate} />
							{r.gate
								? t.run.checkin[
										r.gate.gate === "green"
											? "gateGreen"
											: r.gate.gate === "amber"
												? "gateAmber"
												: "gateRed"
									]
								: t.run.checkin.notChecked}
						</span>
					</div>
					<ul className="mt-2 space-y-2">
						{(
							[
								["after_run", after, t.run.detail.after],
								["next_morning", morning, t.run.detail.morning],
							] as const
						).map(([kind, c, label]) => (
							<li key={kind} className="flex items-center gap-3">
								<span className="min-w-0 flex-1 text-sm">
									<span className="block font-medium">{label}</span>
									<span className="block text-muted-foreground text-xs">
										{c
											? [
													`${t.run.checkin.score} ${c.score}/10`,
													c.area ? t.run.area[c.area] : null,
													c.limp ? t.run.checkin.limp : null,
													c.swelling ? t.run.checkin.swelling : null,
												]
													.filter(Boolean)
													.join(" · ")
											: t.run.checkin.notChecked}
									</span>
								</span>
								<Button size="sm" onClick={() => setCheck(kind)}>
									{t.run.checkin.open}
								</Button>
							</li>
						))}
					</ul>
				</section>

				{pacePts.length > 1 && (
					<ChartCard title={t.run.detail.paceChart}>
						<LineChart
							points={pacePts}
							title={t.run.detail.paceChart}
							tableHeaders={[t.run.detail.elapsed, t.run.detail.pace]}
						/>
					</ChartCard>
				)}
				{hrPts.length > 1 && (
					<ChartCard title={t.run.detail.hrChart}>
						<LineChart
							points={hrPts}
							title={t.run.detail.hrChart}
							tableHeaders={[t.run.detail.elapsed, t.run.detail.hr]}
						/>
					</ChartCard>
				)}
				{cadPts.length > 1 && (
					<ChartCard title={t.run.detail.cadenceChart}>
						<LineChart
							points={cadPts}
							title={t.run.detail.cadenceChart}
							tableHeaders={[t.run.detail.elapsed, t.run.detail.cadence]}
						/>
					</ChartCard>
				)}

				{r.laps.length > 1 && (
					<section
						aria-labelledby="laps-h"
						className="rounded-2xl border bg-card p-4"
					>
						<h2 id="laps-h" className="font-semibold">
							{t.run.detail.laps}
						</h2>
						<table className="mt-2 w-full text-sm">
							<thead>
								<tr className="text-left text-muted-foreground text-xs">
									<th className="pb-1 font-medium">{t.run.detail.lap}</th>
									<th className="pb-1 font-medium">{t.run.detail.distance}</th>
									<th className="pb-1 font-medium">{t.run.detail.time}</th>
									<th className="pb-1 font-medium">{t.run.detail.pace}</th>
									<th className="pb-1 text-right font-medium">
										{t.run.detail.hr}
									</th>
								</tr>
							</thead>
							<tbody className="tabular">
								{r.laps.map((l, i) => (
									<tr key={l.startMs}>
										<td className="py-1">{i + 1}</td>
										<td className="py-1">{km(l.meters)}</td>
										<td className="py-1">{fmt.clock(l.seconds)}</td>
										<td className="py-1">
											{paceText(
												l.meters && l.meters > 50
													? l.seconds / 60 / (l.meters / 1000)
													: null,
											)}
										</td>
										<td className="py-1 text-right">{l.avgHr ?? "–"}</td>
									</tr>
								))}
							</tbody>
						</table>
					</section>
				)}

				{r.notes && (
					<Card>
						<p className="whitespace-pre-wrap text-sm">{r.notes}</p>
					</Card>
				)}

				<div className="grid gap-2">
					{r.hasFile && (
						<a
							href={`/api/runs/${encodeURIComponent(r.id)}/file`}
							download
							className={buttonClass("secondary", "md", "w-full")}
						>
							<Download className="size-5" aria-hidden />
							{t.run.detail.downloadFile}
						</a>
					)}
					<Button variant="danger" className="w-full" onClick={remove}>
						<Trash2 className="size-5" aria-hidden />
						{t.run.detail.delete}
					</Button>
				</div>
				{r.source === "garmin_api" && (
					<p className="text-center text-muted-foreground text-xs">
						{t.run.detail.attribution}
					</p>
				)}
			</div>
			{check && (
				<CheckinSheet
					runId={r.id}
					kind={check}
					initial={check === "after_run" ? after : morning}
					title={r.title || t.run.detail.title}
					open
					onOpenChange={(o) => !o && setCheck(null)}
					onSaved={reload}
				/>
			)}
		</>
	);
}

function ChartCard({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section className="rounded-2xl border bg-card p-4">
			<h2 className="mb-2 font-semibold">{title}</h2>
			{children}
		</section>
	);
}
