// Keep the screen on while `active` (Screen Wake Lock API). Re-acquires after the page becomes
// visible again (the browser releases the lock when it is hidden). Unsupported or denied →
// "unavailable", so the UI can say so instead of failing silently.
import { useEffect, useState } from "react";

export type WakeLockState = "pending" | "active" | "unavailable";

export function useWakeLock(active: boolean): WakeLockState {
	const [state, setState] = useState<WakeLockState>("pending");
	useEffect(() => {
		if (!active) return;
		if (typeof navigator === "undefined" || !("wakeLock" in navigator)) {
			setState("unavailable");
			return;
		}
		let sentinel: WakeLockSentinel | null = null;
		let cancelled = false;
		async function acquire() {
			try {
				const s = await navigator.wakeLock.request("screen");
				if (cancelled) {
					await s.release();
					return;
				}
				sentinel = s;
				setState("active");
				s.addEventListener("release", () => {
					if (sentinel === s) sentinel = null;
				});
			} catch {
				if (!cancelled) setState("unavailable");
			}
		}
		function onVisibility() {
			if (document.visibilityState === "visible" && !sentinel) void acquire();
		}
		void acquire();
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			cancelled = true;
			document.removeEventListener("visibilitychange", onVisibility);
			if (sentinel && !sentinel.released) void sentinel.release();
			sentinel = null;
		};
	}, [active]);
	return state;
}
