import { createFileRoute, Link } from "@tanstack/react-router";
import { ListChecks, Play, Plus } from "lucide-react";
import { buttonClass, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { useNow } from "#/hooks/use-now.ts";
import { format, useT } from "#/i18n/index.ts";
import { NONE, useApp } from "#/lib/app-store.ts";
import { useExerciseMap, useStartWorkout, useUnfinished } from "#/lib/hooks.ts";

export const Route = createFileRoute("/routines/")({ component: Routines });

function Routines() {
	const t = useT();
	const routines = useApp((s) => s.boot?.routines ?? NONE);
	const programme = useApp((s) => s.boot?.programme ?? null);
	const active = useUnfinished(useNow(30_000));
	const exercises = useExerciseMap();
	const start = useStartWorkout();
	return (
		<>
			<PageHeader
				title={t.routines.title}
				action={
					<Link
						to="/routines/$id"
						params={{ id: "new" }}
						className={buttonClass("primary", "md")}
					>
						<Plus className="size-5" aria-hidden />
						{t.routines.new}
					</Link>
				}
			/>
			<div className="space-y-3 px-4">
				{programme && (
					<Link
						to="/programme"
						className="block rounded-2xl border bg-card p-4"
					>
						<p className="font-semibold text-primary-ink text-sm">
							{t.routines.programme}
						</p>
						<p className="font-bold">{programme.name}</p>
					</Link>
				)}
				{routines.length === 0 && (
					<EmptyState
						icon={<ListChecks className="size-8" />}
						title={t.routines.emptyTitle}
						body={t.routines.emptyBody}
					/>
				)}
				{routines.map((r) => (
					<Card key={r.id} className="flex items-center gap-3 p-0">
						<Link
							to="/routines/$id"
							params={{ id: r.id }}
							className="min-w-0 flex-1 py-3 pl-4"
						>
							<p className="truncate font-semibold">{r.name}</p>
							<p className="truncate text-muted-foreground text-sm">
								{r.exercises
									.map((e) => exercises.get(e.exerciseId)?.name ?? e.exerciseId)
									.join(", ") || format(t.common.exercises, { n: 0 })}
							</p>
						</Link>
						{!active && (
							<button
								type="button"
								aria-label={`${t.today.start}: ${r.name}`}
								className="mr-2 flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground"
								onClick={() => void start(r, r.name)}
							>
								<Play className="size-5" aria-hidden />
							</button>
						)}
					</Card>
				))}
			</div>
		</>
	);
}
