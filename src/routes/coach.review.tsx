import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle, ChevronLeft, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type Source, SourceTag } from "#/components/source.tsx";
import { Button, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { fmt, format, useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import { useFetch } from "#/lib/hooks.ts";
import type { ReviewDto } from "#/server/coach/review.ts";

export const Route = createFileRoute("/coach/review")({
	component: ReviewPage,
});

function ReviewPage() {
	const t = useT();
	const { data, loading, reload } = useFetch<ReviewDto | null>(
		"/api/coach/review",
	);
	const [busy, setBusy] = useState(false);

	async function generate() {
		setBusy(true);
		try {
			await api("/api/coach/review", { body: {} });
			reload();
		} catch (err) {
			toast.error(
				err instanceof ApiError ? err.message : t.common.needsConnection,
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<PageHeader
				title={t.review.title}
				subtitle={
					data
						? format(t.review.week, {
								date: fmt.date(Date.parse(data.weekStart), {
									day: "numeric",
									month: "long",
								}),
							})
						: undefined
				}
				action={
					<Link
						to="/coach"
						aria-label={t.coach.title}
						className="flex size-10 items-center justify-center rounded-lg text-muted-foreground"
					>
						<ChevronLeft className="size-6" aria-hidden />
					</Link>
				}
			/>
			<div className="space-y-4 px-4 pb-4">
				{!data && !loading && (
					<Card className="p-0">
						<EmptyState
							icon={<Sparkles className="size-8" />}
							title={t.review.none}
							body={t.review.projectedNote}
						/>
					</Card>
				)}
				{data && <Review review={data} />}
				<Button
					variant={data ? "secondary" : "primary"}
					size="lg"
					className="w-full"
					disabled={busy}
					onClick={() => void generate()}
				>
					{data ? t.review.regenerate : t.review.generate}
				</Button>
			</div>
		</>
	);
}

function Review({ review }: { review: ReviewDto }) {
	const t = useT();
	const f = review.facts;
	const n = review.narrative;
	// With a narrative, the lists are the AI's wording of the engine's facts; without, the facts.
	const list = (title: string, items: string[], source: Source) =>
		items.length > 0 && (
			<Card>
				<h2 className="flex items-center gap-2 font-semibold text-muted-foreground text-sm">
					{title}
					<SourceTag kind={source} />
				</h2>
				<ul className="mt-2 list-disc space-y-1.5 pl-5">
					{items.map((x) => (
						<li key={x}>{x}</li>
					))}
				</ul>
			</Card>
		);
	const lifts = f.lifts.filter((l) => l.current != null);
	return (
		<>
			{n ? (
				<Card className="border-primary">
					<p className="mb-1.5 flex items-center gap-2 text-muted-foreground text-xs">
						<SourceTag kind="ai" />
						{t.adapt.source.aiLabel}
					</p>
					<p className="font-medium text-lg leading-snug">{n.summary}</p>
					{n.ungrounded.length > 0 && (
						<p className="mt-2 flex items-start gap-1 text-muted-foreground text-xs">
							<AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
							{format(t.review.unverified, { nums: n.ungrounded.join(", ") })}
						</p>
					)}
				</Card>
			) : (
				<p className="flex items-center gap-2 text-muted-foreground text-sm">
					<SourceTag kind="rules" />
					{t.review.factsOnly}
				</p>
			)}
			{n && (
				<p className="flex items-center gap-2 text-muted-foreground text-xs">
					<SourceTag kind="rules" />
					{t.adapt.source.review}
				</p>
			)}
			<dl className="grid grid-cols-3 gap-2">
				<Stat
					label={t.review.sessions}
					value={`${f.sessionsDone}/${f.sessionsPlanned}`}
				/>
				<Stat label={t.review.sets} value={`${f.setsDone}/${f.setsPlanned}`} />
				<Stat
					label={t.review.readiness}
					value={f.readinessAvg == null ? "–" : `${fmt.kg(f.readinessAvg)}/5`}
				/>
			</dl>
			{list(t.review.improved, n?.improved ?? f.improved, n ? "ai" : "rules")}
			{list(t.review.stalled, n?.stalled ?? f.stalled, n ? "ai" : "rules")}
			{list(t.review.focus, n?.focus ?? f.focus, n ? "ai" : "rules")}
			{lifts.length > 0 && (
				<Card>
					<h2 className="flex items-center gap-2 font-semibold text-muted-foreground text-sm">
						{t.review.projected}
						<SourceTag kind="rules" />
					</h2>
					<table className="mt-2 w-full text-sm">
						<thead className="text-left text-muted-foreground text-xs">
							<tr>
								<th className="py-1 font-medium">{t.review.colLift}</th>
								<th className="py-1 text-right font-medium">
									{t.review.colNow}
								</th>
								<th className="py-1 text-right font-medium">
									{t.review.col4w}
								</th>
							</tr>
						</thead>
						<tbody className="divide-y">
							{lifts.map((l) => (
								<tr key={l.exerciseId}>
									<td className="py-2 pr-2">{l.name}</td>
									<td className="py-2 text-right tabular">
										{fmt.kg(l.current)} kg
									</td>
									<td className="py-2 text-right text-muted-foreground tabular">
										{l.projected4w == null
											? "–"
											: `${fmt.kg(l.projected4w)} kg`}
									</td>
								</tr>
							))}
						</tbody>
					</table>
					<p className="mt-2 text-muted-foreground text-xs">
						{t.review.projectedNote}
					</p>
				</Card>
			)}
		</>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-2xl border bg-card px-3 py-2.5">
			<dt className="text-muted-foreground text-xs">{label}</dt>
			<dd className="font-bold text-xl tabular">{value}</dd>
		</div>
	);
}
