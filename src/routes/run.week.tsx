import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft, Footprints, WifiOff } from "lucide-react";
import { useState } from "react";
import { dayLabel, MoveSheet, WeekCalendar } from "#/components/run.tsx";
import {
	Button,
	buttonClass,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import type { PlannedRun } from "#/engine/run/plan.ts";
import { format, useT } from "#/i18n/index.ts";
import type { RunningDto } from "#/lib/api-types.ts";
import { useFetch } from "#/lib/hooks.ts";

export const Route = createFileRoute("/run/week")({ component: WeekPage });

function WeekPage() {
	const t = useT();
	const { data, error, reload } = useFetch<RunningDto>("/api/running");
	const [move, setMove] = useState<PlannedRun | null>(null);
	const back = (
		<Link
			to="/run"
			aria-label={t.run.title}
			className={buttonClass("ghost", "sm", "size-11 px-0")}
		>
			<ChevronLeft className="size-5" aria-hidden />
		</Link>
	);
	if (error && !data)
		return (
			<>
				<PageHeader title={t.run.weekTitle} action={back} />
				<EmptyState
					icon={<WifiOff className="size-8" />}
					title={t.common.offlineTitle}
					body={t.common.needsConnection}
				>
					<Button onClick={reload}>{t.common.retry}</Button>
				</EmptyState>
			</>
		);
	const week = data?.week;
	return (
		<>
			<PageHeader
				title={t.run.weekTitle}
				subtitle={
					week
						? `${dayLabel(week.start, { day: "numeric", month: "short" })} – ${dayLabel(week.start + 6, { day: "numeric", month: "short" })} · ${format(t.run.weekTotal, { min: week.total })}`
						: undefined
				}
				action={back}
			/>
			<div className="space-y-3 px-4 pb-6">
				{data && !week && (
					<EmptyState
						icon={<Footprints className="size-8" />}
						title={t.run.noPlanTitle}
						body={t.run.noPlanBody}
					>
						<Link to="/run/setup" className={buttonClass("primary", "lg")}>
							{t.run.setUp}
						</Link>
					</EmptyState>
				)}
				{data && week && (
					<>
						<p className="text-muted-foreground text-sm">
							{t.run.setup.runDaysHint}
						</p>
						<WeekCalendar running={data} onPick={setMove} />
						{week.dropped.length > 0 && (
							<p className="text-muted-foreground text-sm">
								{format(t.run.dropped, { n: week.dropped.length })}
							</p>
						)}
					</>
				)}
			</div>
			{data && move && (
				<MoveSheet
					run={move}
					running={data}
					open
					onOpenChange={(o) => !o && setMove(null)}
					onMoved={reload}
				/>
			)}
		</>
	);
}
