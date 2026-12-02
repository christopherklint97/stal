import { Minus, Plus, Timer } from "lucide-react";
import { useNow } from "#/hooks/use-now.ts";
import { fmt, useT } from "#/i18n/index.ts";
import { useApp } from "#/lib/app-store.ts";

/** Longest rest the logger sets (the same bounds as the exercise menu's rest stepper). */
const MAX_REST = 600;
const STEP = 15;

/**
 * Start the rest timer by hand, with this exercise's rest time (±15 s changes it for the
 * exercise, so the automatic timer uses it too). Off while a timer runs, so it never starts a
 * second one on top of the automatic timer; the running timer has its own controls.
 */
export function RestControl({
	seconds,
	onStart,
	onChange,
}: {
	seconds: number;
	onStart: () => void;
	onChange: (seconds: number) => void;
}) {
	const t = useT();
	const timer = useApp((s) => s.timer);
	const now = useNow(1000, Boolean(timer));
	const resting = timer != null && timer.endsAt > now;
	const step = (d: number) =>
		onChange(Math.min(MAX_REST, Math.max(STEP, seconds + d)));
	const small =
		"flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted disabled:opacity-40";
	return (
		<div className="flex items-center gap-1">
			<button
				type="button"
				aria-label={t.timer.shorter}
				className={small}
				disabled={seconds <= STEP}
				onClick={() => step(-STEP)}
			>
				<Minus className="size-4" aria-hidden />
			</button>
			<button
				type="button"
				className="flex h-12 items-center gap-1.5 rounded-xl bg-muted px-3 font-semibold text-sm disabled:opacity-60"
				disabled={resting || seconds <= 0}
				onClick={onStart}
			>
				<Timer className="size-4 text-primary-ink" aria-hidden />
				<span>{resting ? t.timer.resting : t.timer.start}</span>
				<span className="tabular text-muted-foreground">
					{fmt.clock(seconds)}
				</span>
			</button>
			<button
				type="button"
				aria-label={t.timer.longer}
				className={small}
				disabled={seconds >= MAX_REST}
				onClick={() => step(STEP)}
			>
				<Plus className="size-4" aria-hidden />
			</button>
		</div>
	);
}
