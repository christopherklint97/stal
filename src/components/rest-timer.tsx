import { Timer, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useNow } from "#/hooks/use-now.ts";
import { useWakeLock } from "#/hooks/use-wake-lock.ts";
import { fmt, useT } from "#/i18n/index.ts";
import { adjustTimer, stopTimer, useApp } from "#/lib/app-store.ts";
import { beep } from "#/lib/beep.ts";
import { usePwa } from "./pwa.tsx";

/** How long "Rest over" stays up before the bar goes away. */
const DONE_HOLD_MS = 8000;

/**
 * The rest timer, driven by its end timestamp (so it stays right after the phone sleeps or
 * the app is reopened). Keeps the screen on while it runs; the server's push is the backup.
 */
export function RestTimerBar() {
	const t = useT();
	const timer = useApp((s) => s.timer);
	const { push } = usePwa();
	const now = useNow(250, Boolean(timer));
	const remaining = timer ? (timer.endsAt - now) / 1000 : 0;
	const running = Boolean(timer) && remaining > 0;
	useWakeLock(running);
	const beeped = useRef<string | null>(null);

	useEffect(() => {
		if (!timer) return;
		if (remaining <= 0 && beeped.current !== timer.id) {
			beeped.current = timer.id;
			// Only beep if it just ended (not when reopening the app long after).
			if (-remaining < 5) beep();
		}
		if (remaining * 1000 < -DONE_HOLD_MS) void stopTimer({ cancelPush: false });
	}, [timer, remaining]);

	if (!timer) return null;
	const done = remaining <= 0;
	const progress = done ? 1 : 1 - remaining / (timer.durationMs / 1000);
	return (
		<section
			aria-label={t.timer.label}
			className={`mx-3 mb-2 overflow-hidden rounded-2xl border shadow-lg ${done ? "border-success bg-success-soft" : "bg-card"}`}
		>
			<div className="h-1 bg-muted" aria-hidden>
				<div
					className="h-full bg-primary transition-[width] duration-200"
					style={{ width: `${Math.min(100, progress * 100)}%` }}
				/>
			</div>
			<div className="flex items-center gap-2 px-3 py-2">
				<Timer className="size-5 shrink-0 text-primary-ink" aria-hidden />
				<div
					className="min-w-0 flex-1"
					role="timer"
					aria-live={done ? "assertive" : "off"}
				>
					<div className="tabular font-bold text-2xl leading-none">
						{done ? t.timer.done : fmt.clock(remaining)}
					</div>
					<div className="mt-0.5 truncate text-muted-foreground text-xs">
						{push.subscribed ? t.timer.pushBestEffort : t.timer.pushOff}
					</div>
				</div>
				{!done && (
					<>
						<button
							type="button"
							className="h-12 rounded-xl bg-muted px-3 font-semibold"
							onClick={() => void adjustTimer(-30)}
						>
							−30
						</button>
						<button
							type="button"
							className="h-12 rounded-xl bg-muted px-3 font-semibold"
							onClick={() => void adjustTimer(30)}
						>
							+30
						</button>
					</>
				)}
				<button
					type="button"
					aria-label={done ? t.common.close : t.timer.skip}
					className="flex h-12 items-center rounded-xl bg-muted px-3 font-semibold"
					onClick={() => void stopTimer({ cancelPush: true })}
				>
					{done ? <X className="size-5" aria-hidden /> : t.timer.skip}
				</button>
			</div>
		</section>
	);
}
