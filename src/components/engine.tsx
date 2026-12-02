// Engine surfaces shared by Today and the programme page: the readiness check-in, the deload
// banner, plateau fixes and the weekly volume heatmap. The numbers come from the engine; these
// components only show them and pass the user's choice back.
import { useNavigate } from "@tanstack/react-router";
import {
	AlertTriangle,
	ChevronLeft,
	ChevronRight,
	TrendingDown,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { Group } from "#/engine/comeback.ts";
import type { PlateauFix } from "#/engine/plateau.ts";
import { type Checkin, readinessLevel } from "#/engine/readiness.ts";
import type { HeatLevel } from "#/engine/volume.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import type { EngineDto, PlateauDto } from "#/lib/api-types.ts";
import { NONE, refresh, useApp } from "#/lib/app-store.ts";
import { useExerciseMap, useFetch } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";
import type { VolumeRow } from "#/server/engine.ts";
import { SourceTag } from "./source.tsx";
import { Button, Card, Segmented, Sheet } from "./ui.tsx";

// --- readiness check-in -----------------------------------------------------------------

const SCALE = [1, 2, 3, 4, 5].map((v) => ({ value: v, label: String(v) }));

export function ReadinessSheet({
	open,
	onOpenChange,
	onStart,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onStart: (checkin: Checkin | null) => void;
}) {
	const t = useT();
	const earlier = useApp((s) => s.boot?.engine.checkins ?? NONE);
	const [c, setC] = useState<Checkin>({ sleep: 3, soreness: 2, stress: 2 });
	const level = readinessLevel(c, earlier).level;
	const item = (
		key: keyof Checkin,
		label: string,
		low: string,
		high: string,
	) => (
		<div>
			<p className="mb-1.5 font-semibold text-sm">{label}</p>
			<Segmented
				label={label}
				value={c[key]}
				options={SCALE}
				onChange={(v) => setC((x) => ({ ...x, [key]: v }))}
			/>
			<div className="mt-1 flex justify-between text-muted-foreground text-xs">
				<span>1 · {low}</span>
				<span>5 · {high}</span>
			</div>
		</div>
	);
	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={t.readiness.title}
			description={t.readiness.description}
		>
			<div className="space-y-4">
				{item(
					"sleep",
					t.readiness.sleep,
					t.readiness.sleepLow,
					t.readiness.sleepHigh,
				)}
				{item(
					"soreness",
					t.readiness.soreness,
					t.readiness.sorenessLow,
					t.readiness.sorenessHigh,
				)}
				{item(
					"stress",
					t.readiness.stress,
					t.readiness.stressLow,
					t.readiness.stressHigh,
				)}
				<p
					className={cn(
						"rounded-xl px-3 py-2 text-sm",
						level === "low" ? "bg-muted" : "bg-success-soft",
					)}
					aria-live="polite"
				>
					{level === "low" ? t.readiness.lowNote : t.readiness.normalNote}
				</p>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					onClick={() => onStart(c)}
				>
					{t.readiness.start}
				</Button>
				<Button
					variant="ghost"
					className="w-full"
					onClick={() => onStart(null)}
				>
					{t.readiness.skip}
				</Button>
			</div>
		</Sheet>
	);
}

// --- deload ---------------------------------------------------------------------------------

export function DeloadBanner({ deload }: { deload: EngineDto["deload"] }) {
	const t = useT();
	const [busy, setBusy] = useState(false);
	if (!deload.recommend || deload.dismissed) return null;
	async function act(action: "apply" | "dismiss") {
		setBusy(true);
		try {
			await api("/api/programme/deload", { body: { action } });
			await refresh();
			toast.success(action === "apply" ? t.deload.applied : t.deload.dismissed);
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	const hits = deload.signals.filter((s) => s.hit);
	return (
		<Card className="border-primary">
			<div className="flex items-start gap-3">
				<TrendingDown
					className="mt-0.5 size-5 shrink-0 text-primary-ink"
					aria-hidden
				/>
				<div className="min-w-0">
					<h2 className="flex flex-wrap items-center gap-2 font-bold">
						{t.deload.title}
						<SourceTag kind="rules" />
					</h2>
					<p className="mt-1 text-muted-foreground text-sm">
						{format(t.deload.body, { n: deload.agreeing })}
					</p>
					<ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm">
						{hits.map((s) => (
							<li key={s.code}>{t.deload.signals[s.code]}</li>
						))}
					</ul>
				</div>
			</div>
			<div className="mt-3 flex gap-2">
				<Button
					variant="primary"
					className="flex-1"
					disabled={busy}
					onClick={() => void act("apply")}
				>
					{t.deload.apply}
				</Button>
				<Button disabled={busy} onClick={() => void act("dismiss")}>
					{t.deload.dismiss}
				</Button>
			</div>
		</Card>
	);
}

// --- plateaus ------------------------------------------------------------------------------

export function PlateauCard({ plateau }: { plateau: PlateauDto }) {
	const t = useT();
	const exercises = useExerciseMap();
	const navigate = useNavigate();
	const [busy, setBusy] = useState(false);
	const name = (id: string) => exercises.get(id)?.name ?? id;
	const label = (f: PlateauFix) => {
		switch (f.code) {
			case "deload_first":
				return t.plateau.deloadFirst;
			case "rep_range":
				return format(t.plateau.repRange, {
					from: `${f.from[0]}–${f.from[1]}`,
					to: `${f.to[0]}–${f.to[1]}`,
				});
			case "variation":
				return format(t.plateau.variation, { name: name(f.to) });
			case "volume":
				return format(f.delta > 0 ? t.plateau.volumeUp : t.plateau.volumeDown, {
					group: t.group[f.group].toLowerCase(),
				});
		}
	};
	async function draft(f: PlateauFix) {
		if (f.code === "deload_first") return;
		setBusy(true);
		try {
			const d = await api<{ id: string }>("/api/drafts", {
				body: {
					payload: f.draft,
					rationale: `${format(t.plateau.title, { name: name(plateau.exerciseId) })}: ${label(f)}.`,
				},
			});
			await navigate({ to: "/coach/drafts/$id", params: { id: d.id } });
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Card>
			<h2 className="flex flex-wrap items-center gap-2 font-bold">
				{format(t.plateau.title, { name: name(plateau.exerciseId) })}
				<SourceTag kind="rules" />
			</h2>
			<p className="mt-1 text-muted-foreground text-sm">
				{format(t.plateau.body, {
					kg: fmt.kg(plateau.current),
					weeks: Math.round(plateau.spanWeeks),
				})}
			</p>
			<ul className="mt-3 space-y-2">
				{plateau.fixes.map((f) =>
					f.code === "deload_first" ? (
						<li key={f.code} className="text-sm">
							{label(f)}
						</li>
					) : (
						<li key={f.code}>
							<Button
								className="w-full justify-between text-left"
								disabled={busy}
								onClick={() => void draft(f)}
							>
								<span>{label(f)}</span>
								<ChevronRight className="size-4 shrink-0" aria-hidden />
							</Button>
						</li>
					),
				)}
			</ul>
		</Card>
	);
}

// --- volume heatmap -------------------------------------------------------------------------

const DAY = 86_400_000;

/** Monday 00:00 local time of the week containing `ms`. */
export function weekStart(ms: number): number {
	const d = new Date(ms);
	d.setHours(0, 0, 0, 0);
	d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
	return d.getTime();
}

// Sequential single hue (the brand amber) from light to strong as the week fills up; "above
// range" keeps the strongest fill and adds an icon and a label, so no state is colour-only.
const HEAT: Record<HeatLevel, string> = {
	none: "bg-muted",
	low: "bg-primary/20",
	building: "bg-primary/50",
	target: "bg-primary",
	high: "bg-primary",
};
const LEVELS: HeatLevel[] = ["none", "low", "building", "target", "high"];

export function VolumeHeatmap({ compact = false }: { compact?: boolean }) {
	const t = useT();
	const [offset, setOffset] = useState(0);
	const from = weekStart(Date.now()) - offset * 7 * DAY;
	const to = from + 7 * DAY;
	const { data, error } = useFetch<{ groups: VolumeRow[] }>(
		`/api/volume?from=${from}&to=${to}`,
	);
	const rows = data?.groups ?? [];
	const anyDone = rows.some((r) => r.done > 0);
	return (
		<Card>
			<div className="flex items-center justify-between gap-2">
				<h2 className="font-semibold">{t.volume.title}</h2>
				{!compact && (
					<div className="flex items-center">
						<button
							type="button"
							aria-label={t.volume.prev}
							className="flex size-10 items-center justify-center rounded-lg text-muted-foreground"
							onClick={() => setOffset((o) => Math.min(o + 1, 12))}
						>
							<ChevronLeft className="size-5" aria-hidden />
						</button>
						<span className="text-muted-foreground text-sm tabular">
							{format(t.volume.week, {
								date: fmt.date(from, { day: "numeric", month: "short" }),
							})}
						</span>
						<button
							type="button"
							aria-label={t.volume.next}
							disabled={offset === 0}
							className="flex size-10 items-center justify-center rounded-lg text-muted-foreground disabled:opacity-30"
							onClick={() => setOffset((o) => Math.max(o - 1, 0))}
						>
							<ChevronRight className="size-5" aria-hidden />
						</button>
					</div>
				)}
			</div>
			{!compact && (
				<p className="mt-0.5 text-muted-foreground text-xs">{t.volume.help}</p>
			)}
			{error && (
				<p className="mt-3 text-muted-foreground text-sm">
					{t.common.needsConnection}
				</p>
			)}
			{data && (
				<ul className="mt-3 grid grid-cols-2 gap-1.5">
					{rows.map((r) => (
						<HeatCell key={r.group} row={r} />
					))}
				</ul>
			)}
			{data && !anyDone && (
				<p className="mt-2 text-muted-foreground text-xs">{t.volume.empty}</p>
			)}
			{!compact && (
				<ul
					aria-label={t.volume.legend}
					className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground text-xs"
				>
					{LEVELS.map((l) => (
						<li key={l} className="flex items-center gap-1.5">
							<span
								className={cn("inline-block size-3 rounded-sm", HEAT[l])}
								aria-hidden
							/>
							{l === "high" && <AlertTriangle className="size-3" aria-hidden />}
							{t.volume.levels[l]}
						</li>
					))}
				</ul>
			)}
		</Card>
	);
}

function HeatCell({ row }: { row: VolumeRow }) {
	const t = useT();
	const done = Math.round(row.done * 2) / 2;
	const strong = row.level === "target" || row.level === "high";
	const text =
		row.target > 0
			? format(t.volume.of, { done: fmt.kg(done), target: row.target })
			: format(t.volume.sets, { done: fmt.kg(done) });
	return (
		<li
			className={cn(
				"flex min-h-14 flex-col justify-center rounded-lg px-3 py-1.5",
				HEAT[row.level],
				strong ? "text-primary-foreground" : "text-foreground",
			)}
			title={`${t.group[row.group as Group]}: ${text} · ${t.volume.levels[row.level]}`}
		>
			<span className="flex items-center gap-1 font-semibold text-sm">
				{t.group[row.group as Group]}
				{row.level === "high" && (
					<AlertTriangle
						className="size-3.5"
						aria-label={t.volume.levels.high}
					/>
				)}
			</span>
			<span className="text-xs tabular">
				{text}
				<span className="sr-only"> · {t.volume.levels[row.level]}</span>
			</span>
		</li>
	);
}
