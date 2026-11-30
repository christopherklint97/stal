// Draft changes (from the coach or the engine): a compact card for the chat and the full
// before/after list for the review screen. Nothing here changes the plan; the draft screen's
// Apply does, after the server re-validates.
import { Link } from "@tanstack/react-router";
import {
	ArrowRight,
	ChevronRight,
	ClipboardCheck,
	ShieldX,
} from "lucide-react";
import { format, useT } from "#/i18n/index.ts";
import { useFetch } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";
import type { DraftDto } from "#/server/drafts.ts";

export type DraftView = DraftDto & { names: Record<string, string> };

const fieldKey = (f: string) =>
	(
		[
			"sets",
			"repMin",
			"repMax",
			"targetRir",
			"targetLoadKg",
			"exercise",
			"days",
			"add",
			"goal",
			"race",
			"day",
			"type",
			"minutes",
			"activity",
			"equipment",
			"trainingDays",
			"gymDays",
		] as const
	).find((k) => k === f);

export function DraftChanges({ draft }: { draft: DraftView }) {
	const t = useT();
	const rows = draft.validation.changes;
	return (
		<ul className="divide-y">
			{rows.map((c) => {
				const key = fieldKey(c.field);
				const label = key ? t.draft.field[key] : c.field;
				const name = c.exerciseId
					? (draft.names[c.exerciseId] ?? c.exerciseId)
					: null;
				return (
					<li
						key={`${c.exerciseId}-${c.field}`}
						className="flex flex-col gap-0.5 py-2.5"
					>
						<span className="text-muted-foreground text-xs">
							{name ? `${name} · ${label}` : label}
						</span>
						<span className="flex flex-wrap items-center gap-2 font-semibold tabular">
							{c.before != null && (
								<>
									<span className="text-muted-foreground line-through decoration-1">
										{String(c.before)}
									</span>
									<ArrowRight
										className="size-4 text-muted-foreground"
										aria-label={t.draft.to}
									/>
								</>
							)}
							<span>{String(c.after ?? "–")}</span>
							<span className="ml-auto font-normal text-muted-foreground text-xs">
								{format(t.draft.sessions, { n: c.sessions })}
							</span>
						</span>
					</li>
				);
			})}
		</ul>
	);
}

export function StatusPill({ status }: { status: DraftDto["status"] }) {
	const t = useT();
	return (
		<span
			className={cn(
				"rounded-full px-2 py-0.5 font-semibold text-xs",
				status === "pending" && "bg-primary text-primary-foreground",
				status === "applied" && "bg-success-soft text-foreground",
				status === "blocked" && "bg-muted text-destructive",
				(status === "rejected" || status === "expired") &&
					"bg-muted text-muted-foreground",
			)}
		>
			{t.draft.status[status]}
		</span>
	);
}

/** The card a coach message shows for a draft it created. */
export function DraftCard({ id }: { id: string }) {
	const t = useT();
	const { data } = useFetch<DraftView>(`/api/drafts/${id}`);
	if (!data)
		return <div className="h-24 animate-pulse rounded-2xl border bg-card" />;
	const blocked = data.status === "blocked";
	return (
		<Link
			to="/coach/drafts/$id"
			params={{ id }}
			className="block rounded-2xl border border-primary bg-card p-3"
		>
			<div className="flex items-center gap-2">
				{blocked ? (
					<ShieldX className="size-4 text-destructive" aria-hidden />
				) : (
					<ClipboardCheck className="size-4 text-primary-ink" aria-hidden />
				)}
				<span className="flex-1 font-semibold text-sm">
					{t.draft.kind[data.kind]}
				</span>
				<StatusPill status={data.status} />
			</div>
			{blocked ? (
				<ul className="mt-2 list-disc pl-5 text-sm">
					{data.validation.violations.slice(0, 2).map((v) => (
						<li key={v.code + v.message}>{v.message}</li>
					))}
				</ul>
			) : (
				<DraftChanges draft={data} />
			)}
			<span className="mt-1 flex items-center justify-end gap-1 font-semibold text-primary-ink text-sm">
				{t.draft.open}
				<ChevronRight className="size-4" aria-hidden />
			</span>
		</Link>
	);
}
