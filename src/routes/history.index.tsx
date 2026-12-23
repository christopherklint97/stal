import { createFileRoute, Link } from "@tanstack/react-router";
import {
	Dumbbell,
	History as HistoryIcon,
	Trophy,
	WifiOff,
} from "lucide-react";
import { useEffect, useState } from "react";
import { HistoryTabs } from "#/components/stats.tsx";
import {
	Button,
	buttonClass,
	EmptyState,
	PageHeader,
} from "#/components/ui.tsx";
import { formatSeconds } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { HistorySession } from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";

export const Route = createFileRoute("/history/")({ component: HistoryPage });

function HistoryPage() {
	const t = useT();
	// The Health & energy goal has no record chasing.
	const health = useApp((s) => s.boot?.goal) === "health";
	const first = useFetch<HistorySession[]>("/api/sessions");
	const [more, setMore] = useState<HistorySession[]>([]);
	const [end, setEnd] = useState(false);
	useEffect(() => {
		if (first.data && first.data.length < 20) setEnd(true);
	}, [first.data]);
	const list = [...(first.data ?? []), ...more];

	async function loadMore() {
		const before = list.at(-1)?.startedAt;
		if (!before) return;
		const page = await api<HistorySession[]>(
			`/api/sessions?before=${before}`,
		).catch(() => null);
		if (!page) return;
		setMore([...more, ...page]);
		if (page.length < 20) setEnd(true);
	}

	return (
		<>
			<PageHeader
				title={t.history.title}
				action={
					<Link to="/exercises" className={buttonClass("secondary", "sm")}>
						<Dumbbell className="size-4" aria-hidden />
						{t.nav.exercises}
					</Link>
				}
			/>
			<HistoryTabs />
			<div className="space-y-2 px-4">
				{first.error && !first.data && (
					<EmptyState
						icon={<WifiOff className="size-8" />}
						title={t.common.offlineTitle}
						body={t.history.offline}
					>
						<Button onClick={first.reload}>{t.common.retry}</Button>
					</EmptyState>
				)}
				{first.data && list.length === 0 && (
					<EmptyState
						icon={<HistoryIcon className="size-8" />}
						title={t.history.emptyTitle}
						body={t.history.emptyBody}
					/>
				)}
				{list.map((s) => (
					<Link
						key={s.id}
						to="/history/$id"
						params={{ id: s.id }}
						className="block rounded-2xl border bg-card p-4"
					>
						<div className="flex items-baseline justify-between gap-2">
							<h2 className="truncate font-semibold">{s.title}</h2>
							<span className="shrink-0 text-muted-foreground text-sm">
								{fmt.date(s.startedAt)}
							</span>
						</div>
						<p className="tabular text-muted-foreground text-sm">
							{s.endedAt
								? fmt.duration(s.durationMs ?? s.endedAt - s.startedAt)
								: t.history.unfinished}{" "}
							· {format(t.workout.setsDone, { n: s.sets })} ·{" "}
							{fmt.int(s.volumeKg)} kg
							{s.prs > 0 && !health && (
								<span className="ml-2 inline-flex items-center gap-1 font-semibold text-primary-ink">
									<Trophy className="size-3.5" aria-hidden />
									{format(t.history.prs, { n: s.prs })}
								</span>
							)}
						</p>
						<ul className="mt-2 space-y-0.5 text-sm">
							{s.exercises.map((e) => (
								<li key={e.exerciseId} className="flex justify-between gap-2">
									<span className="min-w-0 truncate">
										{e.sets} × {e.name}
									</span>
									{(e.bestSeconds != null || e.top) && (
										<span className="tabular shrink-0 text-muted-foreground">
											{e.bestSeconds != null
												? formatSeconds(e.bestSeconds)
												: e.top}
										</span>
									)}
								</li>
							))}
						</ul>
					</Link>
				))}
				{list.length > 0 && !end && (
					<Button
						variant="ghost"
						className="w-full"
						onClick={() => void loadMore()}
					>
						{t.history.loadMore}
					</Button>
				)}
			</div>
		</>
	);
}
