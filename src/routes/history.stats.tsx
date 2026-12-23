import { createFileRoute } from "@tanstack/react-router";
import { ChartColumn, WifiOff } from "lucide-react";
import {
	HistoryTabs,
	isPeriod,
	PeriodPicker,
	rangeText,
} from "#/components/stats.tsx";
import { HealthView } from "#/components/stats-health.tsx";
import { StrengthView } from "#/components/stats-strength.tsx";
import { Button, EmptyState, PageHeader } from "#/components/ui.tsx";
import { dayOf } from "#/engine/run/days.ts";
import type { Period } from "#/engine/stats.ts";
import { format, useT } from "#/i18n/index.ts";
import type { StatsDto } from "#/lib/api-types.ts";
import { useFetch } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";

export const Route = createFileRoute("/history/stats")({
	validateSearch: (s: Record<string, unknown>): { period?: Period } =>
		isPeriod(s.period) ? { period: s.period } : {},
	component: StatsPage,
});

const nothingIn = (d: StatsDto) =>
	d.goal === "health"
		? d.totals.workouts + d.totals.activities === 0
		: d.summary.now.workouts === 0;

function StatsPage() {
	const t = useT();
	const { period = "3m" } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { data, error, loading, reload } = useFetch<StatsDto>(
		`/api/stats?period=${period}`,
	);
	return (
		<>
			<PageHeader title={t.history.title} />
			<HistoryTabs />
			<div className="space-y-3 px-4 pb-6">
				<PeriodPicker
					value={period}
					onChange={(p) =>
						void navigate({
							search: { period: p },
							replace: true,
							resetScroll: false,
						})
					}
				/>
				{error && !data && (
					<EmptyState
						icon={<WifiOff className="size-8" />}
						title={t.common.offlineTitle}
						body={t.stats.offline}
					>
						<Button onClick={reload}>{t.common.retry}</Button>
					</EmptyState>
				)}
				{error && data && (
					<div
						role="status"
						className="flex items-center gap-3 rounded-xl bg-muted px-3 py-2 text-sm"
					>
						<p className="flex-1">
							{format(t.stats.stale, { period: t.stats.periods[data.period] })}
						</p>
						<Button onClick={reload}>{t.common.retry}</Button>
					</div>
				)}
				{data && (
					<div
						className={cn(
							"space-y-3 transition-opacity",
							// The earlier period stays, dimmed, until the new one is here.
							loading && data.period !== period && "opacity-50",
						)}
						aria-busy={loading}
					>
						{data.firstDay == null ? (
							<EmptyState
								icon={<ChartColumn className="size-8" />}
								title={t.stats.emptyTitle}
								body={
									data.goal === "health"
										? t.stats.emptyBodyHealth
										: t.stats.emptyBody
								}
							/>
						) : (
							<>
								<p className="text-muted-foreground text-xs">
									{/* Swedish short months already end in a full stop. */}
									{rangeText(
										dayOf(data.from),
										dayOf(data.to),
										t.stats.range,
									).replace(/\.$/, "")}
									. {t.stats.rangeHelp}
								</p>
								{nothingIn(data) ? (
									<EmptyState
										icon={<ChartColumn className="size-8" />}
										title={t.stats.emptyPeriodTitle}
										body={t.stats.emptyPeriodBody}
									/>
								) : data.goal === "health" ? (
									<HealthView data={data} />
								) : (
									<StrengthView data={data} />
								)}
							</>
						)}
					</div>
				)}
			</div>
		</>
	);
}
