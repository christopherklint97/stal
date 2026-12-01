// Running UI pieces shared by the Run tab, the week calendar, Today and run detail: the planned
// run with its steps, the pain gate, check-ins, uploads, manual entry, the watch download and
// moving a run (with the same collision rules the scheduler uses, shown before saving).
import { Link } from "@tanstack/react-router";
import {
	ArrowRightLeft,
	ChevronRight,
	CircleCheck,
	Download,
	Footprints,
	OctagonAlert,
	PenLine,
	Stethoscope,
	TriangleAlert,
	Upload,
	Watch,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import {
	type Gate,
	PAIN_AREAS,
	type PainArea,
	PHYSIO_MESSAGE,
} from "#/engine/run/pain-gate.ts";
import type { PlannedRun, Step } from "#/engine/run/plan.ts";
import {
	type Collision,
	collisions,
	type LiftDay,
} from "#/engine/run/schedule.ts";
import { fmt, format, getLocale, useT } from "#/i18n/index.ts";
import { intlLocale } from "#/i18n/locale.ts";
import { ApiError, api } from "#/lib/api.ts";
import type {
	CheckinDue,
	RunCheckinDto,
	RunDto,
	RunningDto,
} from "#/lib/api-types.ts";
import { cn } from "#/lib/utils.ts";
import {
	Button,
	buttonClass,
	Card,
	Chip,
	Field,
	inputClass,
	Sheet,
} from "./ui.tsx";

const DAY_MS = 86_400_000;

/** A local day number (engine/run/days.ts) as a label; day numbers are UTC-midnight based. */
export function dayLabel(
	day: number,
	o: Intl.DateTimeFormatOptions = {
		weekday: "short",
		day: "numeric",
		month: "short",
	},
): string {
	return new Intl.DateTimeFormat(intlLocale(getLocale()), {
		...o,
		timeZone: "UTC",
	}).format(day * DAY_MS);
}

/** Minutes per km → "6:12 /km". */
export function paceText(minPerKm: number | null | undefined): string {
	if (minPerKm == null || !Number.isFinite(minPerKm) || minPerKm <= 0)
		return "–";
	const s = Math.round(minPerKm * 60);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} /km`;
}

/** Metres → "5.2 km" (one decimal, in the current language's number format). */
export const km = (m: number | null | undefined) =>
	m == null
		? "–"
		: `${new Intl.NumberFormat(intlLocale(getLocale()), {
				minimumFractionDigits: 1,
				maximumFractionDigits: 1,
			}).format(Math.round(m / 100) / 10)} km`;

export function runPace(
	r: Pick<RunDto, "distanceM" | "durationS" | "movingS">,
) {
	if (!r.distanceM || r.distanceM < 100) return null;
	return (r.movingS ?? r.durationS) / 60 / (r.distanceM / 1000);
}

const stepTime = (s: number) =>
	s % 60 === 0
		? `${s / 60} min`
		: s < 60
			? `${s} s`
			: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** The run's steps: warm-up, the repeated run/walk block, cool-down. */
export function StepList({ steps }: { steps: Step[] }) {
	const t = useT();
	return (
		<ol className="space-y-1 text-sm">
			{steps.map((s, i) =>
				s.kind === "repeat" ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: steps are positional
					<li key={i} className="rounded-xl bg-muted px-3 py-2">
						<span className="font-semibold">
							{format(t.run.step.repeat, { n: s.times })}
						</span>
						<ol className="mt-1 space-y-0.5 pl-3">
							{s.steps.map((x, j) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: steps are positional
								<li key={j} className="flex justify-between gap-3">
									<span>{x.kind === "repeat" ? "" : t.run.step[x.kind]}</span>
									<span className="tabular text-muted-foreground">
										{x.kind === "repeat" ? "" : stepTime(x.seconds)}
									</span>
								</li>
							))}
						</ol>
					</li>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: steps are positional
					<li key={i} className="flex justify-between gap-3 px-3">
						<span>{t.run.step[s.kind]}</span>
						<span className="tabular text-muted-foreground">
							{stepTime(s.seconds)}
						</span>
					</li>
				),
			)}
		</ol>
	);
}

const gateTone: Record<Gate, string> = {
	green: "bg-success",
	amber: "bg-primary",
	red: "bg-destructive",
};

export function GateDot({ gate }: { gate: Gate | null | undefined }) {
	const t = useT();
	const label = gate
		? t.run.checkin[
				gate === "green"
					? "gateGreen"
					: gate === "amber"
						? "gateAmber"
						: "gateRed"
			]
		: t.run.checkin.notChecked;
	return (
		<span
			role="img"
			aria-label={label}
			title={label}
			className={cn(
				"inline-block size-2.5 shrink-0 rounded-full",
				gate ? gateTone[gate] : "border border-muted-foreground",
			)}
		/>
	);
}

/** Red/amber state, the physio prompt and the cadence cue. Nothing when all is green. */
export function GateBanner({ running }: { running: RunningDto }) {
	const t = useT();
	const g = running.gate;
	const out: ReactNode[] = [];
	if (g.state === "red")
		out.push(
			<Card key="red" className="border-destructive">
				<div className="flex items-start gap-3">
					<OctagonAlert
						className="mt-0.5 size-5 shrink-0 text-destructive"
						aria-hidden
					/>
					<div className="min-w-0">
						<h2 className="font-bold">{t.run.gate.redTitle}</h2>
						{g.blockedUntil != null && (
							<p className="mt-1 font-semibold text-sm">
								{format(t.run.gate.redUntil, {
									date: dayLabel(g.blockedUntil, {
										weekday: "long",
										day: "numeric",
										month: "long",
									}),
								})}
							</p>
						)}
						<p className="mt-1 text-muted-foreground text-sm">
							{g.painFlag === "red" && g.blockedUntil == null
								? t.run.gate.flag
								: t.run.gate.redBody}
						</p>
					</div>
				</div>
			</Card>,
		);
	else if (g.state === "amber")
		out.push(
			<Card key="amber" className="border-primary">
				<div className="flex items-start gap-3">
					<TriangleAlert
						className="mt-0.5 size-5 shrink-0 text-primary-ink"
						aria-hidden
					/>
					<div className="min-w-0">
						<h2 className="font-bold">{t.run.gate.amberTitle}</h2>
						<p className="mt-1 text-muted-foreground text-sm">
							{g.painFlag === "amber" ? t.run.gate.flag : t.run.gate.amberBody}
						</p>
						{g.provisional && (
							<p className="mt-1 text-muted-foreground text-xs">
								{t.run.gate.provisional}
							</p>
						)}
					</div>
				</div>
			</Card>,
		);
	if (g.physio)
		out.push(
			<Card key="physio" className="border-destructive">
				<div className="flex items-start gap-3">
					<Stethoscope
						className="mt-0.5 size-5 shrink-0 text-destructive"
						aria-hidden
					/>
					<div className="min-w-0">
						<h2 className="font-bold">{t.run.gate.physioTitle}</h2>
						<p className="mt-1 text-muted-foreground text-sm">
							{PHYSIO_MESSAGE}
						</p>
					</div>
				</div>
			</Card>,
		);
	if (g.cadenceCue && g.state !== "red")
		out.push(
			<p key="cadence" className="rounded-2xl border bg-card px-4 py-3 text-sm">
				<Footprints
					className="mr-2 inline size-4 align-[-2px] text-primary-ink"
					aria-hidden
				/>
				{t.run.gate.cadence}
			</p>,
		);
	return out.length ? <div className="space-y-3">{out}</div> : null;
}

/** The planned run: type, time, steps, why, and the actions. */
export function PlannedRunCard({
	run,
	running,
	heading,
	onChanged,
	onWalk,
}: {
	run: PlannedRun;
	running: RunningDto;
	heading: string;
	onChanged: () => void;
	/** Health & energy: log a walk of the run's minutes in its place. */
	onWalk?: (run: PlannedRun) => void;
}) {
	const t = useT();
	const [watch, setWatch] = useState(false);
	const [log, setLog] = useState(false);
	const [move, setMove] = useState(false);
	const [choice, setChoice] = useState<"easy_run" | "rest" | null>(null);
	const blocked = run.status === "blocked";
	// Her daily check-in on the day of this run: the same options as on Today.
	const adjust =
		running.dayAdjust &&
		running.dayAdjust.level !== "normal" &&
		run.day === running.today &&
		(run.status === "planned" || running.dayAdjust.level === "ill_rest")
			? running.dayAdjust
			: null;
	const options = adjust?.options.filter((o) => o !== "walk_only" || onWalk);
	return (
		<Card className={cn(blocked && "opacity-80")}>
			<div className="flex items-center justify-between gap-2 text-sm">
				<span className="font-semibold text-primary-ink">{heading}</span>
				{run.day != null && (
					<span className="text-muted-foreground">{dayLabel(run.day)}</span>
				)}
			</div>
			<h2 className="mt-2 font-bold text-2xl">{t.run.type[run.type]}</h2>
			<p className="text-muted-foreground text-sm">
				<span className="tabular font-semibold text-foreground">
					{format(t.run.minutes, { n: run.minutes })}
				</span>
				{run.km != null && ` · ${format(t.run.about, { km: fmt.kg(run.km) })}`}
				{" · "}
				{running.easyHr
					? format(t.run.easyHr, {
							low: running.easyHr[0],
							high: running.easyHr[1],
						})
					: t.run.easyHrNone}
			</p>
			{blocked ? (
				<p className="mt-3 font-semibold text-destructive text-sm">
					{t.run.blocked}
				</p>
			) : run.status === "done" ? (
				<p className="mt-3 flex items-center gap-2 font-semibold text-sm text-success">
					<CircleCheck className="size-4" aria-hidden />
					{t.run.done}
				</p>
			) : (
				<div className="mt-3">
					<StepList steps={run.steps} />
				</div>
			)}
			{run.reasons.length > 0 && (
				<details className="mt-3 text-sm">
					<summary className="cursor-pointer font-medium text-muted-foreground">
						{t.run.whyLabel}
					</summary>
					<ul className="mt-1 list-disc space-y-0.5 pl-5">
						{run.reasons.map((r) => (
							<li key={r.code}>{r.text}</li>
						))}
					</ul>
				</details>
			)}
			{choice === "rest" ? (
				<p className="mt-4 font-medium text-sm">{t.health.adjust.rested}</p>
			) : (
				adjust &&
				options &&
				choice == null && (
					<div className="mt-4 space-y-2">
						<p className="text-sm">
							{adjust.level === "ill_rest"
								? t.health.adjust.ill_rest
								: adjust.level === "ill_light"
									? t.health.adjust.runIllLight
									: t.health.adjust.low}
						</p>
						{options.map((o, i) => (
							<Button
								key={o}
								variant={i === 0 ? "primary" : "secondary"}
								className="w-full"
								onClick={() =>
									o === "walk_only"
										? onWalk?.(run)
										: setChoice(o === "easy_run" ? "easy_run" : "rest")
								}
							>
								{t.health.adjust.options[o]}
							</Button>
						))}
					</div>
				)
			)}
			{run.status === "planned" && (!adjust || choice === "easy_run") && (
				<div className="mt-4 grid grid-cols-2 gap-2">
					<Button
						variant="primary"
						className="col-span-2"
						onClick={() => setWatch(true)}
					>
						<Watch className="size-5" aria-hidden />
						{t.run.download}
					</Button>
					<Button onClick={() => setLog(true)}>
						<PenLine className="size-5" aria-hidden />
						{t.run.logIt}
					</Button>
					<Button onClick={() => setMove(true)}>
						<ArrowRightLeft className="size-5" aria-hidden />
						{t.run.moveShort}
					</Button>
				</div>
			)}
			<WatchSheet run={run} open={watch} onOpenChange={setWatch} />
			<ManualRunSheet
				open={log}
				onOpenChange={setLog}
				plannedKey={run.key}
				defaultMinutes={run.minutes}
				onSaved={onChanged}
			/>
			<MoveSheet
				run={run}
				running={running}
				open={move}
				onOpenChange={setMove}
				onMoved={onChanged}
			/>
		</Card>
	);
}

/** Download the structured workout and how to get it onto the watch. */
export function WatchSheet({
	run,
	open,
	onOpenChange,
}: {
	run: PlannedRun;
	open: boolean;
	onOpenChange: (o: boolean) => void;
}) {
	const t = useT();
	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={t.run.watch.title}
			description={format(t.run.watch.body, {
				name: `${t.run.type[run.type].toLowerCase()} (${format(t.run.minutes, { n: run.minutes })})`,
			})}
		>
			<a
				href={`/api/running/planned/${encodeURIComponent(run.key)}/workout.fit`}
				download
				className={buttonClass("primary", "lg", "w-full")}
			>
				<Download className="size-5" aria-hidden />
				{t.run.watch.download}
			</a>
			<h3 className="mt-5 font-semibold">{t.run.watch.usbTitle}</h3>
			<ol className="mt-1 list-decimal space-y-1 pl-5 text-sm">
				<li>{t.run.watch.usb1}</li>
				<li>
					{t.run.watch.usb2.split("GARMIN/NewFiles")[0]}
					<code className="rounded bg-muted px-1">GARMIN/NewFiles</code>
					{t.run.watch.usb2.split("GARMIN/NewFiles")[1]}
				</li>
				<li>{t.run.watch.usb3}</li>
			</ol>
			<h3 className="mt-5 font-semibold">{t.run.watch.connectTitle}</h3>
			<p className="mt-1 text-muted-foreground text-sm">
				{t.run.watch.connectBody}
			</p>
			<div className="mt-3">
				<StepList steps={run.steps} />
			</div>
		</Sheet>
	);
}

/** Pick another day this week; clashes are computed with the scheduler's own rules. */
export function MoveSheet({
	run,
	running,
	open,
	onOpenChange,
	onMoved,
}: {
	run: PlannedRun;
	running: RunningDto;
	open: boolean;
	onOpenChange: (o: boolean) => void;
	onMoved: () => void;
}) {
	const t = useT();
	const [day, setDay] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const week = running.week;
	if (!week) return null;
	const from = Math.max(running.today, week.start);
	const days = Array.from({ length: 7 }, (_, i) => week.start + i).filter(
		(d) => d >= from,
	);
	const lifts: LiftDay[] = week.days.flatMap((d) =>
		d.items.flatMap((i) => (i.kind === "lift" ? [i.lift] : [])),
	);
	const base = week.runs.map((r) => ({
		key: r.key,
		type: r.type,
		minutes: r.minutes,
		day: r.day,
		done: r.status === "done",
		blocked: r.status === "blocked",
	}));
	const sig = (c: Collision) => `${c.code}:${c.day}`;
	const had = new Set(
		collisions({
			week: week.start,
			lifts,
			runs: base,
			consecutiveOk: week.consecutiveOk,
		}).map(sig),
	);
	const clashesOn = (d: number) =>
		collisions({
			week: week.start,
			lifts,
			runs: base.map((r) => (r.key === run.key ? { ...r, day: d } : r)),
			consecutiveOk: week.consecutiveOk,
		}).filter((c) => !had.has(sig(c)));
	const taken = (d: number) =>
		week.runs.some((r) => r.key !== run.key && r.day === d);
	const pick = day ?? run.day;
	const clashes = pick != null && pick !== run.day ? clashesOn(pick) : [];

	async function save(date: number | null) {
		setBusy(true);
		try {
			await api(`/api/running/planned/${encodeURIComponent(run.key)}/move`, {
				body: {
					date:
						date == null
							? null
							: new Date(date * DAY_MS).toISOString().slice(0, 10),
				},
			});
			toast.success(t.run.move.moved);
			onOpenChange(false);
			onMoved();
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}

	return (
		<Sheet
			open={open}
			onOpenChange={(o) => {
				if (!o) setDay(null);
				onOpenChange(o);
			}}
			title={format(t.run.move.title, {
				type: t.run.type[run.type].toLowerCase(),
			})}
			description={t.run.move.body}
		>
			<ul className="space-y-2">
				{days.map((d) => {
					const c = d === run.day ? [] : clashesOn(d);
					const hard = c.some((x) => x.severity === "hard");
					const isTaken = taken(d);
					const dayLifts = lifts.filter((l) => l.day === d);
					return (
						<li key={d}>
							<button
								type="button"
								disabled={isTaken}
								aria-pressed={pick === d}
								onClick={() => setDay(d)}
								className={cn(
									"flex min-h-14 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left disabled:opacity-50",
									pick === d ? "border-primary bg-muted" : "bg-card",
								)}
							>
								<span className="w-24 shrink-0 font-semibold">
									{dayLabel(d)}
								</span>
								<span className="min-w-0 flex-1 text-muted-foreground text-xs">
									{dayLifts
										.map(
											(l) =>
												`${l.name}${l.heavyLower ? ` (${t.run.heavyLegs})` : ""}`,
										)
										.join(", ")}
									{isTaken && t.run.move.taken}
								</span>
								{!isTaken && d !== run.day && (
									<span
										className={cn(
											"shrink-0 rounded-full px-2 py-0.5 font-semibold text-xs",
											hard
												? "bg-destructive text-white"
												: c.length
													? "bg-primary text-primary-foreground"
													: "bg-success-soft text-success",
										)}
									>
										{hard
											? t.run.collision.hard
											: c.length
												? t.run.collision.soft
												: t.run.move.ok}
									</span>
								)}
							</button>
						</li>
					);
				})}
			</ul>
			{clashes.length > 0 && (
				<ul className="mt-3 space-y-1" role="status">
					{clashes.map((c) => (
						<li
							key={sig(c)}
							className={cn(
								"flex gap-2 text-sm",
								c.severity === "hard" ? "text-destructive" : "",
							)}
						>
							<TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
							{c.text}
						</li>
					))}
				</ul>
			)}
			<div className="mt-4 grid gap-2">
				<Button
					variant={
						clashes.some((c) => c.severity === "hard") ? "danger" : "primary"
					}
					size="lg"
					disabled={busy || pick == null || pick === run.day}
					onClick={() => pick != null && save(pick)}
				>
					{t.run.move.save}
				</Button>
				<Button variant="ghost" disabled={busy} onClick={() => save(null)}>
					{t.run.move.reset}
				</Button>
			</div>
		</Sheet>
	);
}

const SCORES = Array.from({ length: 11 }, (_, n) => n);

/** 0–10 pain, where, limp, swelling. The answer moves the plan (pain-gate.ts). */
export function CheckinSheet({
	runId,
	kind,
	title,
	open,
	onOpenChange,
	onSaved,
	initial,
}: {
	initial?: RunCheckinDto;
	runId: string;
	kind: CheckinDue["kind"];
	title: string;
	open: boolean;
	onOpenChange: (o: boolean) => void;
	onSaved: (gate: Gate | null) => void;
}) {
	const t = useT();
	const [score, setScore] = useState(initial?.score ?? 0);
	const [area, setArea] = useState<PainArea | null>(initial?.area ?? null);
	const [limp, setLimp] = useState(initial?.limp ?? false);
	const [swelling, setSwelling] = useState(initial?.swelling ?? false);
	const [note, setNote] = useState(initial?.note ?? "");
	const [busy, setBusy] = useState(false);
	async function save() {
		setBusy(true);
		try {
			const res = await api<{ gate: RunDto["gate"] }>(
				`/api/runs/${encodeURIComponent(runId)}/checkin`,
				{
					body: {
						kind,
						score,
						area: score > 0 ? area : null,
						limp,
						swelling,
						note,
					},
				},
			);
			const g = res.gate?.gate ?? null;
			toast.success(g ? t.run.checkin.result[g] : t.run.checkin.saved);
			onOpenChange(false);
			onSaved(g);
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	const tone =
		score <= 3 ? "bg-success" : score <= 5 ? "bg-primary" : "bg-destructive";
	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={
				kind === "after_run"
					? t.run.checkin.titleAfter
					: t.run.checkin.titleMorning
			}
			description={`${title} · ${kind === "after_run" ? t.run.checkin.descAfter : t.run.checkin.descMorning}`}
		>
			<div className="space-y-5">
				<fieldset>
					<legend className="mb-2 flex w-full items-center justify-between font-medium text-sm">
						{t.run.checkin.score}
						<span
							className={cn(
								"tabular rounded-full px-2.5 py-0.5 font-bold text-white",
								tone,
								score > 3 && score <= 5 && "text-primary-foreground",
							)}
						>
							{score}
						</span>
					</legend>
					<div className="grid grid-cols-6 gap-1.5">
						{SCORES.map((n) => (
							<Chip
								key={n}
								active={score === n}
								aria-label={`${t.run.checkin.score} ${n}`}
								className="px-0"
								onClick={() => setScore(n)}
							>
								{n}
							</Chip>
						))}
					</div>
					<p className="mt-1.5 text-muted-foreground text-xs">
						{t.run.checkin.scoreHint}
					</p>
				</fieldset>
				{score > 0 && (
					<fieldset>
						<legend className="mb-2 font-medium text-sm">
							{t.run.checkin.area}
						</legend>
						<div className="flex flex-wrap gap-2">
							{PAIN_AREAS.map((a) => (
								<Chip key={a} active={area === a} onClick={() => setArea(a)}>
									{t.run.area[a]}
								</Chip>
							))}
						</div>
					</fieldset>
				)}
				<div className="flex flex-wrap gap-2">
					<Chip active={limp} onClick={() => setLimp(!limp)}>
						{t.run.checkin.limp}
					</Chip>
					<Chip active={swelling} onClick={() => setSwelling(!swelling)}>
						{t.run.checkin.swelling}
					</Chip>
				</div>
				<Field label={t.run.checkin.note}>
					<input
						className={inputClass}
						value={note}
						maxLength={500}
						onChange={(e) => setNote(e.target.value)}
					/>
				</Field>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					disabled={busy}
					onClick={save}
				>
					{t.run.checkin.save}
				</Button>
			</div>
		</Sheet>
	);
}

/** Check-ins waiting: after the run, and the next morning. */
export function CheckinPrompts({
	due,
	onSaved,
}: {
	due: CheckinDue[];
	onSaved: () => void;
}) {
	const t = useT();
	const [open, setOpen] = useState<CheckinDue | null>(null);
	if (!due.length) return null;
	return (
		<>
			<div className="space-y-2">
				{due.map((d) => (
					<button
						key={`${d.runId}:${d.kind}`}
						type="button"
						onClick={() => setOpen(d)}
						className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-primary bg-card px-4 py-2 text-left"
					>
						<GateDot gate={null} />
						<span className="min-w-0 flex-1">
							<span className="block font-semibold">
								{format(
									d.kind === "after_run"
										? t.run.checkin.dueAfter
										: t.run.checkin.dueMorning,
									{ title: d.title },
								)}
							</span>
							<span className="block text-muted-foreground text-xs">
								{dayLabel(d.day)}
							</span>
						</span>
						<span className="font-semibold text-primary-ink text-sm">
							{t.run.checkin.open}
						</span>
					</button>
				))}
			</div>
			{open && (
				<CheckinSheet
					runId={open.runId}
					kind={open.kind}
					title={open.title}
					open
					onOpenChange={(o) => !o && setOpen(null)}
					onSaved={onSaved}
				/>
			)}
		</>
	);
}

function localNow(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A run logged by hand: date, distance, time, optional HR and effort. */
export function ManualRunSheet({
	open,
	onOpenChange,
	plannedKey = null,
	defaultMinutes = 30,
	onSaved,
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	plannedKey?: string | null;
	defaultMinutes?: number;
	onSaved: () => void;
}) {
	const t = useT();
	const [date, setDate] = useState(localNow);
	const [distance, setDistance] = useState("");
	const [minutes, setMinutes] = useState(String(defaultMinutes));
	const [hr, setHr] = useState("");
	const [rpe, setRpe] = useState("");
	const [busy, setBusy] = useState(false);
	const num = (s: string) => {
		const n = Number(s.replace(",", "."));
		return s.trim() && Number.isFinite(n) ? n : null;
	};
	async function save() {
		const durationMin = num(minutes);
		if (!durationMin) return;
		setBusy(true);
		try {
			await api("/api/runs", {
				body: {
					date,
					tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
					distanceKm: num(distance),
					durationMin,
					avgHr: num(hr) == null ? null : Math.round(num(hr) ?? 0),
					rpe: num(rpe) == null ? null : Math.round(num(rpe) ?? 0),
					plannedKey,
				},
			});
			toast.success(t.run.manualSheet.saved);
			onOpenChange(false);
			onSaved();
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Sheet
			open={open}
			onOpenChange={onOpenChange}
			title={t.run.manualSheet.title}
		>
			<div className="space-y-4">
				<Field label={t.run.manualSheet.date}>
					<input
						type="datetime-local"
						className={inputClass}
						value={date}
						onChange={(e) => setDate(e.target.value)}
					/>
				</Field>
				<div className="grid grid-cols-2 gap-3">
					<Field label={`${t.run.manualSheet.distance} (km)`}>
						<input
							inputMode="decimal"
							className={inputClass}
							value={distance}
							onChange={(e) => setDistance(e.target.value)}
						/>
					</Field>
					<Field label={`${t.run.manualSheet.duration} (min)`}>
						<input
							inputMode="decimal"
							className={inputClass}
							value={minutes}
							onChange={(e) => setMinutes(e.target.value)}
						/>
					</Field>
				</div>
				<div className="grid grid-cols-2 gap-3">
					<Field label={t.run.manualSheet.hr}>
						<input
							inputMode="numeric"
							className={inputClass}
							value={hr}
							onChange={(e) => setHr(e.target.value)}
						/>
					</Field>
					<Field label={t.run.manualSheet.rpe}>
						<input
							inputMode="numeric"
							className={inputClass}
							value={rpe}
							onChange={(e) => setRpe(e.target.value)}
						/>
					</Field>
				</div>
				<Button
					variant="primary"
					size="lg"
					className="w-full"
					disabled={busy || !num(minutes)}
					onClick={save}
				>
					{t.run.manualSheet.save}
				</Button>
			</div>
		</Sheet>
	);
}

type IngestResult = {
	file: string;
	status: "created" | "enriched" | "duplicate" | "skipped" | "error";
	runId: string | null;
	reason?: string;
};

/** Several .fit files or a .zip at once; the server dedupes. */
export function UploadSheet({
	open,
	onOpenChange,
	onDone,
}: {
	open: boolean;
	onOpenChange: (o: boolean) => void;
	onDone: () => void;
}) {
	const t = useT();
	const input = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const [results, setResults] = useState<IngestResult[] | null>(null);
	async function upload(files: FileList | null) {
		if (!files?.length) return;
		const form = new FormData();
		for (const f of files) form.append("file", f);
		form.append("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
		setBusy(true);
		setResults(null);
		try {
			const res = await fetch("/api/runs/upload", {
				method: "POST",
				body: form,
				credentials: "same-origin",
			});
			const data = (await res.json().catch(() => null)) as
				| IngestResult[]
				| { error?: string; results?: IngestResult[] }
				| null;
			if (!res.ok || !Array.isArray(data)) {
				// A 422 still lists each file and why it couldn't be read.
				const failed = data && !Array.isArray(data) ? data : null;
				if (failed?.results) setResults(failed.results);
				throw new ApiError(res.status, failed?.error ?? res.statusText);
			}
			setResults(data);
			const added = data.filter(
				(r) => r.status === "created" || r.status === "enriched",
			).length;
			toast.success(format(t.run.uploadSheet.summary, { n: added }));
			onDone();
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
			if (input.current) input.current.value = "";
		}
	}
	return (
		<Sheet
			open={open}
			onOpenChange={(o) => {
				if (!o) setResults(null);
				onOpenChange(o);
			}}
			title={t.run.uploadSheet.title}
			description={t.run.uploadSheet.body}
		>
			<input
				ref={input}
				type="file"
				multiple
				accept=".fit,.FIT,.zip,application/zip,application/vnd.ant.fit"
				className="sr-only"
				aria-label={t.run.uploadSheet.pick}
				onChange={(e) => upload(e.target.files)}
			/>
			<Button
				variant="primary"
				size="lg"
				className="w-full"
				disabled={busy}
				onClick={() => input.current?.click()}
			>
				<Upload className="size-5" aria-hidden />
				{busy ? t.run.uploadSheet.uploading : t.run.uploadSheet.pick}
			</Button>
			{results && (
				<ul className="mt-4 divide-y rounded-xl border">
					{results.map((r, i) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: one row per uploaded file
							key={i}
							className="flex items-center gap-3 px-3 py-2 text-sm"
						>
							<span className="min-w-0 flex-1 truncate">{r.file}</span>
							<span
								className={cn(
									"shrink-0 font-semibold",
									r.status === "created" || r.status === "enriched"
										? "text-success"
										: r.status === "error"
											? "text-destructive"
											: "text-muted-foreground",
								)}
								title={r.reason}
							>
								{t.run.uploadSheet[r.status]}
							</span>
							{r.runId && (
								<Link
									to="/run/$id"
									params={{ id: r.runId }}
									aria-label={r.file}
									className="text-primary-ink"
								>
									<ChevronRight className="size-4" aria-hidden />
								</Link>
							)}
						</li>
					))}
				</ul>
			)}
		</Sheet>
	);
}

/** One run in a list: day, distance, time, pace, gate. */
export function RunRow({ run }: { run: RunDto }) {
	const t = useT();
	const p = runPace(run);
	return (
		<Link
			to="/run/$id"
			params={{ id: run.id }}
			className="flex min-h-14 items-center gap-3 px-4 py-2"
		>
			<GateDot gate={run.gate?.gate} />
			<span className="min-w-0 flex-1">
				<span className="block truncate font-medium">
					{run.title || t.run.detail.title}
				</span>
				<span className="block text-muted-foreground text-xs">
					{dayLabel(run.day)} · {t.run.source[run.source]}
				</span>
			</span>
			<span className="tabular text-right text-sm">
				<span className="block font-semibold">{km(run.distanceM)}</span>
				<span className="block text-muted-foreground text-xs">
					{Math.round(run.durationS / 60)} min · {paceText(p)}
				</span>
			</span>
			<ChevronRight className="size-4 text-muted-foreground" aria-hidden />
		</Link>
	);
}

/** The week: lifts and runs per day, lift first, with the clashes the scheduler found. */
export function WeekCalendar({
	running,
	onPick,
}: {
	running: RunningDto;
	onPick?: (run: PlannedRun) => void;
}) {
	const t = useT();
	const week = running.week;
	if (!week) return null;
	const byKey = new Map(week.runs.map((r) => [r.key, r]));
	return (
		<ol className="divide-y rounded-2xl border bg-card">
			{week.days.map((d) => {
				const isToday = d.day === running.today;
				const clashes = week.collisions.filter((c) => c.day === d.day);
				return (
					<li
						key={d.day}
						className={cn(
							"flex gap-3 px-4 py-3",
							d.day < running.today && "opacity-60",
						)}
					>
						<div className="w-12 shrink-0">
							<span
								className={cn(
									"block font-semibold text-sm",
									isToday && "text-primary-ink",
								)}
							>
								{t.run.weekday[(d.day - week.start) % 7]}
							</span>
							<span className="tabular block text-muted-foreground text-xs">
								{dayLabel(d.day, { day: "numeric", month: "short" })}
							</span>
						</div>
						<div className="min-w-0 flex-1 space-y-1.5">
							{d.items.length === 0 && (
								<span className="block text-muted-foreground text-sm">–</span>
							)}
							{d.items.map((item) =>
								item.kind === "lift" ? (
									<div
										key={`l:${item.lift.id}`}
										className="flex items-center gap-2 text-sm"
									>
										<span className="rounded bg-muted px-1.5 py-0.5 font-semibold text-xs">
											{t.run.lift}
										</span>
										<span className="truncate">{item.lift.name}</span>
										{item.lift.heavyLower && (
											<span className="shrink-0 text-muted-foreground text-xs">
												{t.run.heavyLegs}
											</span>
										)}
										{item.lift.done && (
											<CircleCheck
												className="size-4 shrink-0 text-success"
												aria-label={t.run.done}
											/>
										)}
									</div>
								) : (
									<RunItem
										key={`r:${item.run.key}`}
										run={byKey.get(item.run.key)}
										fallback={item.run}
										onPick={onPick}
									/>
								),
							)}
							{clashes.map((c) => (
								<p
									key={`${c.code}:${c.runKey}`}
									className={cn(
										"flex gap-1.5 text-xs",
										c.severity === "hard"
											? "text-destructive"
											: "text-muted-foreground",
									)}
								>
									<TriangleAlert
										className="mt-px size-3.5 shrink-0"
										aria-hidden
									/>
									{c.text}
								</p>
							))}
						</div>
					</li>
				);
			})}
		</ol>
	);
}

function RunItem({
	run,
	fallback,
	onPick,
}: {
	run: PlannedRun | undefined;
	fallback: { type: PlannedRun["type"]; minutes: number; done: boolean };
	onPick?: (run: PlannedRun) => void;
}) {
	const t = useT();
	const type = run?.type ?? fallback.type;
	const status = run?.status ?? (fallback.done ? "done" : "planned");
	const body = (
		<>
			<span
				className={cn(
					"rounded px-1.5 py-0.5 font-semibold text-xs",
					status === "blocked"
						? "bg-destructive text-white"
						: "bg-primary text-primary-foreground",
				)}
			>
				{t.nav.run}
			</span>
			<span className="truncate">{t.run.type[type]}</span>
			<span className="tabular shrink-0 text-muted-foreground text-xs">
				{format(t.run.minutes, { n: run?.minutes ?? fallback.minutes })}
			</span>
			{status === "done" && (
				<CircleCheck
					className="size-4 shrink-0 text-success"
					aria-label={t.run.done}
				/>
			)}
		</>
	);
	return run && status === "planned" && onPick ? (
		<button
			type="button"
			onClick={() => onPick(run)}
			className="flex min-h-9 w-full items-center gap-2 text-left text-sm"
		>
			{body}
			<ArrowRightLeft
				className="ml-auto size-4 shrink-0 text-primary-ink"
				aria-hidden
			/>
		</button>
	) : (
		<div className="flex items-center gap-2 text-sm">{body}</div>
	);
}
