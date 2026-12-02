import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle, ChevronLeft, ShieldCheck, ShieldX } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	DraftChanges,
	type DraftView,
	StatusPill,
} from "#/components/drafts.tsx";
import { SourceTag } from "#/components/source.tsx";
import { Button, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { fmt, useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import { refresh } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";

export const Route = createFileRoute("/coach/drafts/$id")({
	component: DraftPage,
});

function DraftPage() {
	const t = useT();
	const { id } = Route.useParams();
	const { data, error, reload } = useFetch<DraftView>(`/api/drafts/${id}`);
	const [busy, setBusy] = useState(false);

	async function decide(action: "apply" | "reject") {
		setBusy(true);
		try {
			await api(`/api/drafts/${id}/${action}`, { body: {} });
			if (action === "apply") await refresh();
			toast.success(action === "apply" ? t.draft.applied : t.draft.rejected);
		} catch (err) {
			// 409: the plan moved on and the draft no longer passes; show why.
			toast.error(
				err instanceof ApiError && err.status === 409
					? err.message
					: t.common.needsConnection,
			);
		} finally {
			setBusy(false);
			reload();
		}
	}

	const back = (
		<Link
			to="/coach"
			className="flex size-10 items-center justify-center rounded-lg text-muted-foreground"
			aria-label={t.coach.title}
		>
			<ChevronLeft className="size-6" aria-hidden />
		</Link>
	);

	if (error && !data)
		return (
			<>
				<PageHeader title={t.draft.title} action={back} />
				<EmptyState
					icon={<ShieldX className="size-8" />}
					title={t.draft.notFound}
					body={t.common.needsConnection}
				/>
			</>
		);
	if (!data) return <PageHeader title={t.draft.title} action={back} />;

	const v = data.validation;
	const pending = data.status === "pending";
	return (
		<>
			<PageHeader
				title={t.draft.kind[data.kind]}
				subtitle={`${t.draft.from[data.source]} · ${fmt.date(data.createdAt)}`}
				action={back}
			/>
			<div className="space-y-4 px-4 pb-4">
				<div className="flex items-center gap-2">
					<StatusPill status={data.status} />
					<SourceTag kind={data.source === "coach" ? "ai" : "rules"} />
				</div>
				{data.rationale && (
					<Card>
						<h2 className="font-semibold text-muted-foreground text-sm">
							{t.draft.why}
						</h2>
						<p className="mt-1">{data.rationale}</p>
					</Card>
				)}
				{v.changes.length > 0 && (
					<Card className="py-2">
						<h2 className="pt-1 font-semibold text-muted-foreground text-sm">
							{t.draft.changes}
						</h2>
						<DraftChanges draft={data} />
					</Card>
				)}
				{v.violations.length > 0 && (
					<Card className="border-destructive">
						<h2 className="flex items-center gap-2 font-semibold text-destructive">
							<ShieldX className="size-5" aria-hidden />
							{t.draft.violations}
						</h2>
						<ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
							{v.violations.map((x) => (
								<li key={x.code + x.message}>{x.message}</li>
							))}
						</ul>
					</Card>
				)}
				{v.warnings.length > 0 && (
					<Card>
						<h2 className="flex items-center gap-2 font-semibold">
							<AlertTriangle className="size-5 text-primary-ink" aria-hidden />
							{t.draft.warnings}
						</h2>
						<ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
							{v.warnings.map((w) => (
								<li key={w}>{w}</li>
							))}
						</ul>
					</Card>
				)}
				<p className="flex items-start gap-2 text-muted-foreground text-xs">
					<ShieldCheck className="size-4 shrink-0" aria-hidden />
					<span>
						<SourceTag kind="rules" className="mr-1.5" />
						{t.draft.checked}
					</span>
				</p>
				{pending && (
					<div className="flex gap-2">
						<Button
							variant="primary"
							size="lg"
							className="flex-1"
							disabled={busy || !v.ok}
							onClick={() => void decide("apply")}
						>
							{t.draft.apply}
						</Button>
						<Button
							size="lg"
							disabled={busy}
							onClick={() => void decide("reject")}
						>
							{t.draft.reject}
						</Button>
					</div>
				)}
			</div>
		</>
	);
}
