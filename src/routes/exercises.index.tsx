import { createFileRoute, Link } from "@tanstack/react-router";
import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { CustomExerciseSheet } from "#/components/custom-exercise.tsx";
import { Button, Chip, inputClass, PageHeader } from "#/components/ui.tsx";
import {
	filterExercises,
	MUSCLE_FILTERS,
} from "#/components/workout/exercise-picker.tsx";
import { format, useT } from "#/i18n/index.ts";
import { NONE, useApp } from "#/lib/app-store.ts";

export const Route = createFileRoute("/exercises/")({
	component: ExercisesPage,
});

function ExercisesPage() {
	const t = useT();
	const exercises = useApp((s) => s.boot?.exercises ?? NONE);
	const lastPerformance = useApp((s) => s.boot?.lastPerformance);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const used = useMemo(
		() => new Set(Object.keys(lastPerformance ?? {})),
		[lastPerformance],
	);
	const muscles = MUSCLE_FILTERS.find(([k]) => k === filter)?.[1] ?? null;
	const results = useMemo(
		() => filterExercises(exercises, query, muscles, used),
		[exercises, query, muscles, used],
	);
	const shown = results.slice(0, 100);
	return (
		<>
			<PageHeader
				title={t.exercises.title}
				action={
					<Button variant="primary" onClick={() => setCreating(true)}>
						<Plus className="size-5" aria-hidden />
						{t.exercises.custom}
					</Button>
				}
			/>
			<div className="sticky top-0 z-10 space-y-2 bg-background px-4 pb-2">
				<div className="relative">
					<Search
						className="pointer-events-none absolute top-3.5 left-3 size-5 text-muted-foreground"
						aria-hidden
					/>
					<input
						type="search"
						className={`${inputClass} pl-10`}
						placeholder={t.exercises.search}
						aria-label={t.exercises.search}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>
				<div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
					{MUSCLE_FILTERS.map(([key]) => (
						<Chip
							key={key}
							active={filter === key}
							className="shrink-0"
							onClick={() => setFilter(filter === key ? null : key)}
						>
							{t.muscleGroup[key]}
						</Chip>
					))}
				</div>
			</div>
			<ul className="divide-y px-4">
				{shown.map((e) => (
					<li key={e.id}>
						<Link
							to="/exercises/$id"
							params={{ id: e.id }}
							className="flex min-h-14 flex-col justify-center py-2"
						>
							<span className="font-medium">{e.name}</span>
							<span className="text-muted-foreground text-xs">
								{[
									e.primary
										.map((m) => t.muscle[m as keyof typeof t.muscle] ?? m)
										.join(", "),
									used.has(e.id) ? t.exercises.usedBefore : null,
									e.custom ? t.exercises.custom : null,
								]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</Link>
					</li>
				))}
			</ul>
			{results.length > shown.length && (
				<p className="py-3 text-center text-muted-foreground text-sm">
					{format(t.exercises.more, { n: results.length - shown.length })}
				</p>
			)}
			{results.length === 0 && (
				<p className="py-6 text-center text-muted-foreground text-sm">
					{t.exercises.noMatch}
				</p>
			)}
			<CustomExerciseSheet
				open={creating}
				onOpenChange={setCreating}
				initialName={query}
			/>
		</>
	);
}
