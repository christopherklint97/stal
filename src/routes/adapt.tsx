import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ChevronLeft,
	ChevronRight,
	ClipboardCheck,
	MessageCircle,
	WifiOff,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	DecisionChecks,
	DecisionList,
	decisionNote,
	healthNextText,
	when,
} from "#/components/adapt.tsx";
import { liftWeekOf } from "#/components/lift-week.tsx";
import { dayLabel } from "#/components/run.tsx";
import { SourceLegend, SourceTag } from "#/components/source.tsx";
import {
	Button,
	buttonClass,
	Card,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import { useNow } from "#/hooks/use-now.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { healthLastAt } from "#/lib/adapt-text.ts";
import { ApiError, api } from "#/lib/api.ts";
import type { AdaptDto, Bootstrap } from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";

export const Route = createFileRoute("/adapt")({ component: AdaptPage });

function AdaptPage() {
	const t = useT();
	const boot = useApp((s) => s.boot);
	const now = useNow(60_000);
	const { data, error, reload } = useFetch<AdaptDto>("/api/adapt");
	const health = boot?.goal === "health";
	return (
		<>
			<PageHeader
				title={health ? t.adapt.weekTitle : t.adapt.title}
				subtitle={t.adapt.subtitle}
				action={
					<Link
						to="/"
						aria-label={t.adapt.back}
						className="flex size-11 items-center justify-center rounded-lg text-muted-foreground"
					>
						<ChevronLeft className="size-6" aria-hidden />
					</Link>
				}
			/>
			<div className="space-y-4 px-4 pb-6">
				{error && !data && (
					<Card className="p-0">
						<EmptyState
							icon={<WifiOff className="size-8" />}
							title={t.common.offlineTitle}
							body={t.adapt.unavailable}
						>
							<Button onClick={reload}>{t.common.retry}</Button>
						</EmptyState>
					</Card>
				)}
				{data &&
					boot &&
					(health ? (
						<HealthSection data={data} boot={boot} />
					) : (
						<RulesSection data={data} boot={boot} now={now} />
					))}
				{data && <AiSection data={data} onChanged={reload} />}
				<Card>
					<h2 className="font-semibold">{t.adapt.source.info}</h2>
					<div className="mt-2">
						<SourceLegend health={health} />
					</div>
				</Card>
			</div>
		</>
	);
}

function SectionHead({
	title,
	kind,
	state,
}: {
	title: string;
	kind: "rules" | "ai";
	state?: string;
}) {
	return (
		<div className="flex items-center gap-2">
			<h2 className="flex-1 font-bold text-lg">{title}</h2>
			{state && (
				<span className="font-semibold text-muted-foreground text-sm">
					{state}
				</span>
			)}
			<SourceTag kind={kind} />
		</div>
	);
}

function RulesSection({
	data,
	boot,
	now,
}: {
	data: AdaptDto;
	boot: Bootstrap;
	now: number;
}) {
	const t = useT();
	const d = data.rules.last;
	const next = boot.programme ? liftWeekOf(boot.programme, now).next : null;
	return (
		<Card>
			<SectionHead title={t.adapt.rules.title} kind="rules" />
			<p className="mt-1 text-muted-foreground text-sm">{t.adapt.rules.what}</p>
			{d ? (
				<>
					<p className="mt-3 font-medium text-sm">
						{format(t.adapt.rules.lastRan, {
							when: when(d.finishedAt),
							title: d.title,
						})}
					</p>
					<Link
						to="/history/$id"
						params={{ id: d.sessionId }}
						className="flex min-h-11 items-center gap-1 font-semibold text-primary-ink text-sm"
					>
						{d.title}
						<ChevronRight className="size-4" aria-hidden />
					</Link>
					{(d.edited || !d.recorded) && (
						<p className="text-muted-foreground text-xs">
							{decisionNote(t, d)}
						</p>
					)}
					<h3 className="mt-3 font-semibold text-muted-foreground text-sm">
						{t.adapt.rules.decided}
					</h3>
					<DecisionList d={d} />
					<h3 className="mt-3 mb-1.5 font-semibold text-muted-foreground text-sm">
						{t.adapt.rules.checks}
					</h3>
					<DecisionChecks d={d} />
				</>
			) : (
				<p className="mt-3 text-sm">{t.adapt.rules.neverRan}</p>
			)}
			<p className="mt-3 rounded-xl bg-muted px-3 py-2 font-medium text-sm">
				{next
					? format(t.adapt.rules.next, {
							day: dayLabel(next.day, { weekday: "short" }),
						})
					: t.adapt.rules.nextAny}
			</p>
		</Card>
	);
}

function HealthSection({ data, boot }: { data: AdaptDto; boot: Bootstrap }) {
	const t = useT();
	const h = data.health;
	const checkins = boot.health?.profile.checkinMode !== "off";
	const last = h ? healthLastAt(h, checkins) : null;
	const why = (boot.health?.reasons ?? [])
		.map((r) => t.health.reasons[r])
		.filter((x): x is string => !!x);
	return (
		<Card>
			<SectionHead title={t.adapt.health.title} kind="rules" />
			<p className="mt-1 text-muted-foreground text-sm">
				{checkins ? t.adapt.health.what : t.adapt.health.whatNoCheckin}
			</p>
			<p className="mt-3 font-medium text-sm">
				{last != null
					? format(t.adapt.health.last, { when: fmt.date(last) })
					: t.adapt.health.never}
			</p>
			{why.length > 0 && (
				<>
					<h3 className="mt-3 mb-1.5 font-semibold text-muted-foreground text-sm">
						{t.adapt.health.thisWeek}
					</h3>
					<ul className="list-disc space-y-1 pl-5 text-sm">
						{why.map((w) => (
							<li key={w}>{w}</li>
						))}
					</ul>
				</>
			)}
			<p className="mt-3 rounded-xl bg-muted px-3 py-2 font-medium text-sm">
				{healthNextText(t, boot)}
			</p>
		</Card>
	);
}

function AiSection({
	data,
	onChanged,
}: {
	data: AdaptDto;
	onChanged: () => void;
}) {
	const t = useT();
	const navigate = useNavigate();
	const [busy, setBusy] = useState(false);
	const ai = data.ai;
	const usd = (n: number) => `$${n.toFixed(2)}`;

	async function runReview() {
		setBusy(true);
		try {
			await api("/api/coach/review", { body: {} });
			await navigate({ to: "/coach/review" });
		} catch (err) {
			toast.error(
				err instanceof ApiError ? err.message : t.common.needsConnection,
			);
		} finally {
			setBusy(false);
		}
	}
	async function turnOnWeekly() {
		setBusy(true);
		try {
			await api("/api/coach/settings", {
				method: "PUT",
				body: { weeklyReviewAuto: true },
			});
			toast.success(t.adapt.ai.turnedOn);
			onChanged();
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}

	const last = ai.lastCall
		? format(
				ai.lastCall.state === "ok"
					? t.adapt.ai.lastRun
					: ai.lastCall.state === "running"
						? t.adapt.ai.lastRunRunning
						: t.adapt.ai.lastRunFailed,
				{
					task: t.adapt.ai.task[ai.lastCall.task] ?? ai.lastCall.task,
					when: when(ai.lastCall.at),
				},
			)
		: null;
	return (
		<Card>
			<SectionHead
				title={t.adapt.ai.title}
				kind="ai"
				state={ai.enabled ? t.adapt.ai.on : t.adapt.ai.off}
			/>
			<p className="mt-1 text-muted-foreground text-sm">
				{data.goal === "health" ? t.adapt.ai.whatHealth : t.adapt.ai.what}
			</p>
			{!ai.enabled && <p className="mt-3 text-sm">{t.adapt.ai.offNoKey}</p>}
			{ai.enabled && (
				<div className="mt-3 divide-y text-sm">
					{ai.reviewAvailable && (
						<div className="py-2">
							<p className="font-semibold">{t.adapt.ai.weekly}</p>
							<p>
								{ai.weeklyReviewAuto
									? t.adapt.ai.weeklyAuto
									: t.adapt.ai.weeklyManual}
							</p>
							{ai.nextReview && (
								<p className="font-medium text-primary-ink">
									{ai.nextReview.due
										? t.adapt.ai.dueNow
										: format(t.adapt.ai.nextReview, {
												when: when(ai.nextReview.at, ai.tz),
											})}
								</p>
							)}
							{ai.lastReview && (
								<p className="text-muted-foreground">
									{format(t.adapt.ai.lastReview, {
										when: when(ai.lastReview.at),
										kind: ai.lastReview.narrative
											? t.adapt.ai.reviewKind.ai
											: t.adapt.ai.reviewKind.facts,
									})}
								</p>
							)}
						</div>
					)}
					<div className="py-2">
						<p className={last ? "" : "font-medium"}>
							{last ??
								(ai.reviewAvailable
									? t.adapt.ai.neverRun
									: t.adapt.ai.neverRunHealth)}
						</p>
					</div>
					<div className="py-2">
						<p className="tabular">
							{format(t.adapt.ai.spend, {
								cost: usd(ai.spend.costUsd),
								cap: usd(ai.spend.capUsd),
							})}
						</p>
						{ai.spend.globalCapReached && (
							<p className="text-destructive">{t.adapt.ai.capReached}</p>
						)}
					</div>
				</div>
			)}
			{ai.pendingDrafts > 0 && (
				<Link
					to="/coach"
					className="mt-2 flex min-h-11 items-center gap-2 font-semibold text-primary-ink text-sm"
				>
					<ClipboardCheck className="size-4" aria-hidden />
					{format(t.adapt.ai.drafts, { n: ai.pendingDrafts })}
					<ChevronRight className="size-4" aria-hidden />
				</Link>
			)}
			{ai.enabled && (
				<div className="mt-3 grid gap-2">
					{ai.reviewAvailable && (
						<Button
							variant="primary"
							disabled={busy}
							onClick={() => void runReview()}
						>
							{t.adapt.ai.runReview}
						</Button>
					)}
					{ai.reviewAvailable && !ai.weeklyReviewAuto && (
						<Button disabled={busy} onClick={() => void turnOnWeekly()}>
							{t.adapt.ai.turnOnWeekly}
						</Button>
					)}
					<Link to="/coach" className={buttonClass("secondary", "md")}>
						<MessageCircle className="size-5" aria-hidden />
						{t.adapt.ai.ask}
					</Link>
				</div>
			)}
		</Card>
	);
}
