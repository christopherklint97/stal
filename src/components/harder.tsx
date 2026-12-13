// "Harder version" (Health & energy): one rung up in a slot when the current exercise is too
// easy. The sheet asks the server what the next step would be, shows it in plain words and
// switches only when she confirms. Refusals (a slot kept easy, the top of the ladder) come back
// as plain text. Needs a connection.
import { ChevronsUp } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { HarderDto } from "#/lib/api-types.ts";
import { refresh } from "#/lib/app-store.ts";
import { exerciseImages } from "#/lib/exercise-images.ts";
import { useExerciseMap } from "#/lib/hooks.ts";
import { Button, Sheet } from "./ui.tsx";

type Planned = Extract<HarderDto, { ok: true }>["planned"];

/** The menu button that opens the harder-version sheet. */
export function HarderButton({ onClick }: { onClick: () => void }) {
	const t = useT();
	return (
		<Button className="w-full justify-start py-3 text-left" onClick={onClick}>
			<ChevronsUp className="size-5 shrink-0" aria-hidden />
			<span className="flex flex-col">
				<span>{t.health.harder.button}</span>
				<span className="font-normal text-muted-foreground text-xs">
					{t.health.harder.hint}
				</span>
			</span>
		</Button>
	);
}

export function HarderSheet({
	slot,
	at,
	onOpenChange,
	onApplied,
}: {
	/** `pattern@level`; null: closed. */
	slot: string | null;
	/** Asked during a workout: its start. */
	at?: number;
	onOpenChange: (open: boolean) => void;
	onApplied?: (planned: NonNullable<Planned>) => void;
}) {
	const t = useT();
	const h = t.health.harder;
	const exercises = useExerciseMap();
	const [preview, setPreview] = useState<HarderDto | "offline" | null>(null);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		setPreview(null);
		if (!slot) return;
		let live = true;
		api<HarderDto>("/api/week/harder", { body: { slot } })
			.then((r) => live && setPreview(r))
			.catch(() => live && setPreview("offline"));
		return () => {
			live = false;
		};
	}, [slot]);
	const name = (id: string, tempo: "3-1-1" | "pause" | null) => {
		const n = exercises.get(id)?.name ?? id;
		if (tempo === "3-1-1") return `${n}, ${t.health.logger.slow}`;
		if (tempo === "pause") return `${n}, ${t.health.logger.pause}`;
		return n;
	};

	async function use() {
		if (!slot) return;
		setBusy(true);
		try {
			const r = await api<HarderDto>("/api/week/harder", {
				body: { slot, apply: true, ...(at != null ? { at } : {}) },
			});
			if (!r.ok) {
				setPreview(r);
				return;
			}
			if (r.planned) onApplied?.(r.planned);
			toast.success(format(h.done, { name: name(r.to, r.toTempo) }));
			onOpenChange(false);
			await refresh();
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}

	// The end position shows the movement best (the bottom of a squat, not standing).
	const pictures =
		preview && preview !== "offline" && preview.ok
			? exerciseImages(preview.to)
			: [];
	const picture = pictures[1] ?? pictures[0];
	return (
		<Sheet open={slot != null} onOpenChange={onOpenChange} title={h.title}>
			<div className="space-y-4" aria-live="polite">
				{preview == null ? (
					<p className="text-muted-foreground text-sm">{h.loading}</p>
				) : preview === "offline" || !preview.ok ? (
					<>
						<p className="text-sm">
							{preview === "offline"
								? t.common.needsConnection
								: preview.message}
						</p>
						<Button className="w-full" onClick={() => onOpenChange(false)}>
							{h.ok}
						</Button>
					</>
				) : (
					<>
						{picture && (
							<img
								src={picture}
								alt=""
								width={850}
								height={567}
								className="aspect-[3/2] w-full rounded-xl border bg-white object-contain"
							/>
						)}
						<p className="font-semibold">
							{format(h.confirm, {
								to: name(preview.to, preview.toTempo),
								from: name(preview.from, preview.fromTempo),
							})}
						</p>
						<p className="text-muted-foreground text-sm">{h.firstTime}</p>
						<div className="flex flex-col gap-2">
							<Button
								variant="primary"
								size="lg"
								disabled={busy}
								onClick={() => void use()}
							>
								{h.use}
							</Button>
							<Button disabled={busy} onClick={() => onOpenChange(false)}>
								{h.keep}
							</Button>
						</div>
					</>
				)}
			</div>
		</Sheet>
	);
}
