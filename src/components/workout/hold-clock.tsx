import { Square, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { formatSeconds, holdClock } from "#/engine/timed.ts";
import { useNow } from "#/hooks/use-now.ts";
import { useWakeLock } from "#/hooks/use-wake-lock.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { HOLD_MAX_MS } from "#/lib/app-store.ts";
import { beep } from "#/lib/beep.ts";
import { cn } from "#/lib/utils.ts";

/**
 * The running clock of a hold or carry, in place of the set's seconds and tick: a few seconds to
 * get ready, then it counts up, sounds at the target and goes on until it is stopped, so holding
 * longer counts. Driven by its start time, so it stays right after the phone sleeps.
 */
export function HoldClock({
	startsAt,
	target,
	index,
	onStop,
	onCancel,
}: {
	startsAt: number;
	target: number | null;
	index: number;
	onStop: (held: number) => void;
	onCancel: () => void;
}) {
	const t = useT();
	const { lead, held } = holdClock({ startsAt }, useNow(200));
	useWakeLock(true);
	const ready = lead > 0;
	const reached = !ready && target != null && held >= target;
	const signal = ready ? "ready" : reached ? "reached" : "go";
	const late = signal === "reached" ? held - (target ?? 0) : held;
	const last = useRef(signal);
	useEffect(() => {
		// Only as it happens, not for one that passed while the phone was locked. The target
		// sounds different from "rest over" (beep's own notes).
		if (last.current !== signal && late < 3)
			beep(signal === "go" ? [1320] : [1320, 1760]);
		last.current = signal;
	}, [signal, late]);
	const forgotten = held * 1000 >= HOLD_MAX_MS;
	useEffect(() => {
		if (forgotten) onCancel();
	}, [forgotten, onCancel]);
	const stopRef = useRef<HTMLButtonElement>(null);
	useEffect(() => stopRef.current?.focus({ preventScroll: true }), []);
	return (
		<>
			<div
				className={cn(
					"flex h-12 min-w-0 items-center rounded-xl border pl-4",
					reached ? "border-success bg-success-soft" : "border-primary",
				)}
			>
				<div
					role="timer"
					aria-label={format(t.workout.hold.timer, { n: index })}
					className="min-w-0 flex-1 truncate"
				>
					<span className="tabular font-bold text-2xl">
						{ready ? lead : fmt.clock(held)}
					</span>
					<span className="ml-2 text-muted-foreground text-sm">
						{ready
							? t.workout.hold.ready
							: target != null &&
								format(t.workout.hold.of, { time: formatSeconds(target) })}
					</span>
				</div>
				<button
					type="button"
					aria-label={t.workout.hold.cancel}
					onClick={onCancel}
					className="flex size-12 shrink-0 items-center justify-center text-muted-foreground"
				>
					<X className="size-5" aria-hidden />
				</button>
			</div>
			<button
				ref={stopRef}
				type="button"
				aria-label={format(t.workout.hold.stop, { n: index })}
				onClick={() => {
					// Read the clock at the tap, not at the last redraw.
					const now = holdClock({ startsAt }, Date.now()).held;
					if (now > 0) onStop(now);
					else onCancel();
				}}
				className="flex size-12 items-center justify-center justify-self-end rounded-xl bg-primary text-primary-foreground"
			>
				<Square className="size-5 fill-current" aria-hidden />
			</button>
		</>
	);
}
