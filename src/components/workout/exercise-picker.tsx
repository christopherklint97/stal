import { Plus, Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { format, useT } from "#/i18n/index.ts";
import type { ExerciseSummary } from "#/lib/api-types.ts";
import { NONE, useApp } from "#/lib/app-store.ts";
import { CustomExerciseSheet } from "../custom-exercise.tsx";
import { Button, Chip, inputClass, Sheet } from "../ui.tsx";

export const MUSCLE_FILTERS = [
	["chest", ["chest"]],
	["back", ["lats", "middle back", "lower back", "traps"]],
	["shoulders", ["shoulders"]],
	["arms", ["biceps", "triceps", "forearms"]],
	[
		"legs",
		["quadriceps", "hamstrings", "glutes", "calves", "adductors", "abductors"],
	],
	["core", ["abdominals"]],
] as const;

const GYM_CATEGORIES = new Set([
	"strength",
	"powerlifting",
	"olympic weightlifting",
	"strongman",
]);

export function filterExercises(
	list: ExerciseSummary[],
	query: string,
	muscles: readonly string[] | null,
	used: Set<string>,
) {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return list
		.filter((e) => !e.archived)
		.filter((e) => words.every((w) => e.name.toLowerCase().includes(w)))
		.filter((e) => !muscles || e.primary.some((m) => muscles.includes(m)))
		.filter((e) => words.length > 0 || GYM_CATEGORIES.has(e.category))
		.sort(
			(a, b) =>
				Number(used.has(b.id)) - Number(used.has(a.id)) ||
				Number(b.custom) - Number(a.custom) ||
				a.name.localeCompare(b.name),
		);
}

export function ExercisePicker({
	open,
	onOpenChange,
	title,
	onPick,
	extra,
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	title: string;
	onPick: (e: ExerciseSummary) => void;
	/** Shown above the search (a swap's harder version). */
	extra?: ReactNode;
}) {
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
	const shown = results.slice(0, 60);
	return (
		<>
			<Sheet open={open} onOpenChange={onOpenChange} title={title}>
				{extra && <div className="mb-3">{extra}</div>}
				<div className="sticky top-0 z-10 -mx-5 space-y-2 bg-card px-5 pb-2">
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
					<div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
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
				<ul className="divide-y">
					{shown.map((e) => (
						<li key={e.id}>
							<button
								type="button"
								className="flex min-h-14 w-full flex-col items-start justify-center py-2 text-left"
								onClick={() => {
									onPick(e);
									onOpenChange(false);
								}}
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
							</button>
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
				<Button className="mt-3 w-full" onClick={() => setCreating(true)}>
					<Plus className="size-5" aria-hidden />
					{t.exercises.createCustom}
				</Button>
			</Sheet>
			<CustomExerciseSheet
				open={creating}
				onOpenChange={setCreating}
				initialName={query}
				onCreated={(e) => {
					onPick(e);
					onOpenChange(false);
				}}
			/>
		</>
	);
}
