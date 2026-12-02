// Where a number or suggestion comes from: "Rules" (Stål's engine, no AI) or "AI" (the optional
// coach). A small marker, a legend and the 44 px info button that opens it.
import { Cog, Info, Sparkles } from "lucide-react";
import { useState } from "react";
import { useT } from "#/i18n/index.ts";
import { cn } from "#/lib/utils.ts";
import { Sheet } from "./ui.tsx";

export type Source = "rules" | "ai";

/** A small, non-interactive marker: "Rules" (the engine, no AI) or "AI" (the coach). */
export function SourceTag({
	kind,
	className,
}: {
	kind: Source;
	className?: string;
}) {
	const t = useT();
	const Icon = kind === "ai" ? Sparkles : Cog;
	const label =
		kind === "ai" ? t.adapt.source.aiLabel : t.adapt.source.rulesLabel;
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px align-middle font-semibold text-[11px] leading-4",
				kind === "ai"
					? "border-primary/60 text-primary-ink"
					: "border-border bg-muted text-muted-foreground",
				className,
			)}
			title={label}
		>
			<Icon className="size-3" aria-hidden />
			<span aria-hidden>
				{kind === "ai" ? t.adapt.source.ai : t.adapt.source.rules}
			</span>
			<span className="sr-only">{label}</span>
		</span>
	);
}

/** "Who decides what": a 44 px info button and its sheet. */
export function SourceInfo({ health = false }: { health?: boolean }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				aria-label={t.adapt.source.info}
				className="flex size-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground"
				onClick={() => setOpen(true)}
			>
				<Info className="size-5" aria-hidden />
			</button>
			<Sheet open={open} onOpenChange={setOpen} title={t.adapt.source.info}>
				<SourceLegend health={health} />
			</Sheet>
		</>
	);
}

export function SourceLegend({ health = false }: { health?: boolean }) {
	const t = useT();
	return (
		<ul className="space-y-3 text-sm">
			<li className="flex items-start gap-2">
				<SourceTag kind="rules" className="mt-0.5 min-w-14 justify-center" />
				<span>
					{health ? t.adapt.source.infoRulesHealth : t.adapt.source.infoRules}
				</span>
			</li>
			<li className="flex items-start gap-2">
				<SourceTag kind="ai" className="mt-0.5 min-w-14 justify-center" />
				<span>
					{health ? t.adapt.source.infoAiHealth : t.adapt.source.infoAi}
				</span>
			</li>
			<li className="text-muted-foreground">{t.adapt.source.infoSafety}</li>
		</ul>
	);
}
