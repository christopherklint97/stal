// "How to do it": an exercise's steps (in her language), the muscles it works and, for the
// dataset's exercises, a start and an end picture. Opened from exercise names on Today and in
// the logger; the steps come from the server (cached for offline by the service worker), the
// pictures are static files.
import { Link } from "@tanstack/react-router";
import { CircleHelp } from "lucide-react";
import { type ReactNode, useId } from "react";
import { format, useT } from "#/i18n/index.ts";
import type { ExerciseDetail } from "#/lib/api-types.ts";
import { exerciseImages } from "#/lib/exercise-images.ts";
import { useExerciseMap, useFetch } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";
import { buttonClass, Sheet } from "./ui.tsx";

/** An exercise name that opens its how-to sheet (44 px tall, a real button). */
export function HowToName({
	name,
	label,
	onOpen,
	className,
	children,
}: {
	name: string;
	/** Accessible name when the button shows more than the name. */
	label?: string;
	onOpen: () => void;
	className?: string;
	/** Shown instead of the bare name (e.g. the name with its sets). */
	children?: ReactNode;
}) {
	const t = useT();
	return (
		<button
			type="button"
			aria-haspopup="dialog"
			aria-label={label ?? format(t.exercises.howToOpen, { name })}
			className={cn(
				"-my-1 flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg text-left",
				className,
			)}
			onClick={onOpen}
		>
			{children ?? (
				<span className="min-w-0 underline decoration-muted-foreground/50 decoration-dotted underline-offset-4">
					{name}
				</span>
			)}
			<CircleHelp
				className="size-4 shrink-0 text-muted-foreground"
				aria-hidden
			/>
		</button>
	);
}

export function HowToSheet({
	exerciseId,
	onOpenChange,
	children,
}: {
	/** null: closed. */
	exerciseId: string | null;
	onOpenChange: (open: boolean) => void;
	/** Extra actions under the steps (e.g. the harder version). */
	children?: ReactNode;
}) {
	const t = useT();
	const stepsId = useId();
	const exercises = useExerciseMap();
	const ex = exerciseId ? exercises.get(exerciseId) : undefined;
	const { data, error, loading } = useFetch<ExerciseDetail>(
		exerciseId ? `/api/exercises/${encodeURIComponent(exerciseId)}` : null,
	);
	const detail = data?.exercise.id === exerciseId ? data.exercise : null;
	const name = ex?.name ?? detail?.name ?? exerciseId ?? "";
	const pictures =
		detail?.images ?? (exerciseId ? exerciseImages(exerciseId) : []);
	const primary = ex?.primary ?? detail?.primary ?? [];
	return (
		<Sheet
			open={exerciseId != null}
			onOpenChange={onOpenChange}
			title={name}
			description={
				primary.length > 0
					? `${t.exercises.works}: ${primary
							.map((m) => t.muscle[m as keyof typeof t.muscle] ?? m)
							.join(", ")}`
					: undefined
			}
		>
			<div className="space-y-4">
				{pictures.length > 0 && (
					<div className="grid grid-cols-2 gap-2">
						{pictures.map((src, i) => (
							<img
								key={src}
								src={src}
								alt={format(t.exercises.picture, {
									name,
									n: i + 1,
									total: pictures.length,
								})}
								width={850}
								height={567}
								loading="lazy"
								decoding="async"
								className="aspect-[3/2] w-full rounded-xl border bg-white object-contain"
							/>
						))}
					</div>
				)}
				<section aria-labelledby={stepsId}>
					<h3 id={stepsId} className="font-semibold">
						{t.exercises.steps}
					</h3>
					{detail ? (
						detail.instructions.length > 0 ? (
							<ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm">
								{detail.instructions.map((line) => (
									<li key={line}>{line}</li>
								))}
							</ol>
						) : (
							<p className="mt-1 text-muted-foreground text-sm">
								{t.exercises.noSteps}
							</p>
						)
					) : (
						<p
							className="mt-1 text-muted-foreground text-sm"
							aria-live="polite"
						>
							{error && !loading ? t.exercises.stepsOffline : "…"}
						</p>
					)}
				</section>
				{children}
				{exerciseId && (
					<Link
						to="/exercises/$id"
						params={{ id: exerciseId }}
						className={buttonClass("secondary", "md", "w-full")}
						onClick={() => onOpenChange(false)}
					>
						{t.exercises.fullPage}
					</Link>
				)}
				{pictures.length > 0 && (
					<p className="text-muted-foreground text-xs">{t.exercises.source}</p>
				)}
			</div>
		</Sheet>
	);
}
