import { Trophy } from "lucide-react";
import { useEffect } from "react";
import { fmt, format, useT } from "#/i18n/index.ts";
import { showPr, useApp } from "#/lib/app-store.ts";

/** In-session PR alert: shown on top for a few seconds after the set that beat a record. */
export function PrAlertBanner() {
	const t = useT();
	const alert = useApp((s) => s.prAlert);
	useEffect(() => {
		if (!alert) return;
		const id = setTimeout(() => showPr(null), 6000);
		return () => clearTimeout(id);
	}, [alert]);
	if (!alert) return null;
	const { hit } = alert;
	const value =
		hit.kind === "e1rm"
			? format(t.pr.e1rm, { value: fmt.kg(Math.round(hit.value * 10) / 10) })
			: hit.kind === "weight"
				? format(t.pr.weight, { value: fmt.kg(hit.value) })
				: hit.kind === "reps"
					? format(t.pr.reps, { value: fmt.kg(hit.value), reps: hit.reps ?? 0 })
					: format(t.pr.volume, { value: fmt.int(hit.value) });
	const delta = hit.previous != null ? hit.value - hit.previous : null;
	return (
		<div
			role="status"
			aria-live="assertive"
			className="pt-safe pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-3"
		>
			<button
				type="button"
				onClick={() => showPr(null)}
				className="pointer-events-auto mt-3 flex w-full max-w-md items-center gap-3 rounded-2xl bg-primary px-4 py-3 text-left text-primary-foreground shadow-xl"
			>
				<Trophy className="size-8 shrink-0" aria-hidden />
				<span className="min-w-0">
					<span className="block font-bold text-lg leading-tight">
						{t.pr.title}
					</span>
					<span className="block truncate font-medium text-sm">
						{alert.exerciseName}
					</span>
					<span className="block font-semibold text-base">
						{value}
						{delta != null && delta > 0
							? ` ${format(t.pr.delta, { value: fmt.kg(Math.round(delta * 10) / 10) })}`
							: ""}
					</span>
				</span>
			</button>
		</div>
	);
}
