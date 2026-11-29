import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Trophy, WifiOff } from "lucide-react";
import { Button, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { SET_TYPE_SHORT } from "#/components/workout/set-row.tsx";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { SessionDetail } from "#/lib/api-types.ts";
import { outbox, refresh, scheduleFlush } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";

export const Route = createFileRoute("/history/$id")({
	component: SessionPage,
});

function SessionPage() {
	const { id } = Route.useParams();
	const t = useT();
	const navigate = useNavigate();
	const { data, error, reload } = useFetch<SessionDetail>(
		`/api/sessions/${id}`,
	);

	if (error && !data)
		return (
			<EmptyState
				icon={<WifiOff className="size-8" />}
				title={t.common.offlineTitle}
				body={t.history.detailOffline}
			>
				<Button onClick={reload}>{t.common.retry}</Button>
			</EmptyState>
		);
	if (!data) return null;
	const { session, entries, prs } = data;
	const prBySet = new Map(prs.map((p) => [p.setLogId, p]));
	const done = entries
		.flatMap((e) => e.sets)
		.filter((s) => s.setType !== "warmup");
	const volume = done.reduce(
		(v, s) => v + (s.weightKg ?? 0) * (s.reps ?? 0),
		0,
	);

	async function remove() {
		if (!window.confirm(t.history.deleteConfirm)) return;
		const now = Date.now();
		// Deleting goes through the same queue as logging, so it works offline too.
		await outbox.enqueue("session", {
			...session,
			deletedAt: now,
			updatedAt: now,
		});
		scheduleFlush(0);
		await refresh();
		await navigate({ to: "/history" });
	}

	return (
		<>
			<PageHeader
				title={session.title}
				subtitle={`${fmt.date(session.startedAt, { weekday: "long", day: "numeric", month: "long" })} · ${fmt.time(session.startedAt)}`}
			/>
			<div className="space-y-3 px-4 pb-6">
				<div className="grid grid-cols-3 gap-2 text-center">
					<Stat
						label={t.history.duration}
						value={
							session.endedAt
								? fmt.duration(session.endedAt - session.startedAt)
								: "–"
						}
					/>
					<Stat label={t.history.sets} value={String(done.length)} />
					<Stat label={t.history.volume} value={`${fmt.int(volume)} kg`} />
				</div>
				{prs.length > 0 && (
					<p className="flex items-center gap-2 rounded-xl bg-primary px-3 py-2 font-semibold text-primary-foreground text-sm">
						<Trophy className="size-4" aria-hidden />
						{format(t.history.prs, { n: prs.length })}
					</p>
				)}
				{entries.map((e) => (
					<Card key={e.id}>
						<Link
							to="/exercises/$id"
							params={{ id: e.exerciseId }}
							className="font-semibold text-primary-ink"
						>
							{e.name}
						</Link>
						<ol className="mt-2 space-y-1">
							{e.sets.map((s, i) => {
								const pr = prBySet.get(s.id);
								return (
									<li
										key={s.id}
										className="tabular flex items-center gap-3 text-sm"
									>
										<span className="w-6 text-muted-foreground">
											{SET_TYPE_SHORT[s.setType] || i + 1}
										</span>
										<span className="font-medium">
											{fmt.kg(s.weightKg)} kg × {s.reps ?? "–"}
										</span>
										{s.rpe != null && (
											<span className="text-muted-foreground">
												{format(t.common.rpe, { n: s.rpe })}
											</span>
										)}
										{s.rir != null && (
											<span className="text-muted-foreground">
												{format(t.common.rir, { n: s.rir })}
											</span>
										)}
										{pr && (
											<span className="ml-auto inline-flex items-center gap-1 font-semibold text-primary-ink text-xs">
												<Trophy className="size-3.5" aria-hidden />
												{t.prKind[pr.kind as keyof typeof t.prKind] ?? pr.kind}
											</span>
										)}
									</li>
								);
							})}
						</ol>
						{e.notes && (
							<p className="mt-2 text-muted-foreground text-sm">{e.notes}</p>
						)}
					</Card>
				))}
				{session.notes && (
					<Card>
						<p className="text-sm whitespace-pre-wrap">{session.notes}</p>
					</Card>
				)}
				<Button
					variant="danger"
					className="w-full"
					onClick={() => void remove()}
				>
					{t.history.delete}
				</Button>
			</div>
		</>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-2xl border bg-card px-2 py-3">
			<div className="tabular font-bold text-lg">{value}</div>
			<div className="text-muted-foreground text-xs">{label}</div>
		</div>
	);
}
