// Today for the Health & energy goal (research 05 §4): the daily check-in, Next up with its
// 10-minute version, the week's queue and three plain weekly bars. No streaks, no red marks.

import { Link } from "@tanstack/react-router";
import {
	AlertTriangle,
	Bell,
	CheckCircle2,
	ChevronRight,
	Circle,
	Footprints,
	HeartPulse,
	MinusCircle,
	MoreHorizontal,
	Play,
	Plus,
	Timer,
	Trash2,
	X,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import type { DailyCheckin, DayOption } from "#/engine/health/checkin.ts";
import { hasHarder } from "#/engine/health/ladders.ts";
import { modeNotes, type Weekday } from "#/engine/health/profile.ts";
import { legsLead, type SessionPlan } from "#/engine/health/session.ts";
import {
	ACTIVITY_KINDS,
	type ActivityKind,
	DEFAULT_INTENSITY,
	type Intensity,
} from "#/engine/health/week.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import type {
	HealthDto,
	HealthQueueItem,
	RunningDto,
} from "#/lib/api-types.ts";
import { refresh } from "#/lib/app-store.ts";
import { useExerciseMap, useFetch, useStartPlanned } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";
import { HarderButton, HarderSheet } from "./harder.tsx";
import { HowToName, HowToSheet } from "./how-to.tsx";
import { CheckinPrompts, GateBanner, PlannedRunCard } from "./run.tsx";
import {
	Button,
	buttonClass,
	Card,
	Chip,
	inputClass,
	Segmented,
	Sheet,
} from "./ui.tsx";

type Messages = ReturnType<typeof useT>;

export function itemTitle(t: Messages, q: HealthQueueItem): string {
	if (q.kind === "strength")
		return q.gym
			? t.health.today.gymTitle
			: format(t.health.today.strengthTitle, { label: q.label ?? "A" });
	if (q.kind === "mobility") return t.health.today.mobilityTitle;
	return t.health.activity.kinds[q.modality ?? "brisk_walk"];
}

const planItemOf = (h: HealthDto, q: HealthQueueItem) =>
	`${h.weekStart}:${q.id}`;

export type ActivityDraft = {
	kind: ActivityKind;
	minutes: number;
	intensity: Intensity;
	planItem: string | null;
};

export function HealthToday({
	health: h,
	canStart,
}: {
	health: HealthDto;
	canStart: boolean;
}) {
	const t = useT();
	const [logging, setLogging] = useState<ActivityDraft | null>(null);
	const [menu, setMenu] = useState<HealthQueueItem | null>(null);
	const next = h.queue.find((q) => q.id === h.nextUp) ?? null;
	// The walk-to-run path: the run plan's gate, pain check-ins and today's run.
	const hasRuns = h.queue.some((q) => q.run);
	const running = useFetch<RunningDto>(hasRuns ? "/api/running" : null);
	const runChanged = () => {
		running.reload();
		void refresh();
	};
	const logFor = (q: HealthQueueItem, minutes = q.minutes, easy = false) =>
		setLogging({
			kind: q.modality ?? "brisk_walk",
			minutes,
			intensity: easy ? "easy" : DEFAULT_INTENSITY[q.modality ?? "brisk_walk"],
			planItem: planItemOf(h, q),
		});
	// Light mode can stand on top of pregnancy or early postpartum: show each note that applies.
	const modeNotesShown = modeNotes(
		h.profile,
		Date.parse(`${h.today}T12:00:00Z`),
	).map((m) => t.health.today[`${m}Note`]);
	return (
		<>
			{h.mode === "blocked" && (
				<Card className="border-destructive">
					<h2 className="flex items-center gap-2 font-bold text-lg">
						<AlertTriangle className="size-5 text-destructive" aria-hidden />
						{t.health.today.blockedTitle}
					</h2>
					<p className="mt-1 text-sm">{t.health.today.blockedBody}</p>
					<Link
						to="/settings"
						hash="goal"
						className="mt-3 inline-block font-semibold text-primary-ink text-sm"
					>
						{t.health.settings.title}
					</Link>
				</Card>
			)}
			<ReminderCards health={h} />
			{h.flags
				.filter((f) => f !== "ENERGY_TREND_LOW")
				.map((f) => (
					<Card key={f} className="border-primary/50" role="note">
						<p className="flex gap-2 text-sm">
							<HeartPulse
								className="mt-0.5 size-5 shrink-0 text-primary-ink"
								aria-hidden
							/>
							{t.health.flags[f]}
						</p>
					</Card>
				))}
			{h.profile.checkinMode !== "off" && h.mode !== "blocked" && (
				<CheckinCard health={h} />
			)}
			{hasRuns && running.data && (
				<>
					<GateBanner running={running.data} />
					<CheckinPrompts due={running.data.checkinsDue} onSaved={runChanged} />
				</>
			)}
			{h.runPath === "setup" && (
				<Link
					to="/run/setup"
					className="flex min-h-14 items-center gap-3 rounded-2xl border bg-card px-4 py-2"
				>
					<Footprints
						className="size-5 shrink-0 text-primary-ink"
						aria-hidden
					/>
					<span className="min-w-0 flex-1">
						<span className="block font-semibold">
							{t.health.today.runSetupTitle}
						</span>
						<span className="block text-muted-foreground text-xs">
							{t.health.today.runSetupBody}
						</span>
					</span>
					<ChevronRight className="size-4 shrink-0" aria-hidden />
				</Link>
			)}
			{modeNotesShown.map((note) => (
				<p key={note} className="rounded-xl bg-muted p-3 text-sm">
					{note}
				</p>
			))}
			{h.welcomeBack && next && (
				<p className="rounded-xl bg-primary/10 p-3 font-medium text-sm">
					{t.health.today.welcomeBack}
				</p>
			)}
			{next ? (
				<NextUp
					health={h}
					item={next}
					canStart={canStart}
					onLog={logFor}
					running={running.data}
					onRunChanged={runChanged}
				/>
			) : (
				h.mode !== "blocked" &&
				h.queue.length > 0 && (
					<Card>
						<p className="font-semibold">
							{/* Something is left, just not today: a heavy leg day yesterday. */}
							{h.queue.some(
								(q) =>
									q.kind === "strength" &&
									!q.extra &&
									!q.done &&
									!q.dropped &&
									q.status === "planned",
							)
								? t.health.today.restDay
								: t.health.today.allDone}
						</p>
					</Card>
				)
			)}
			{h.mode !== "blocked" && <Targets health={h} />}
			{h.queue.length > 0 && (
				<WeekQueue
					health={h}
					next={h.nextUp}
					onMenu={setMenu}
					running={running.data}
				/>
			)}
			<Activities
				health={h}
				onAdd={() =>
					setLogging({
						kind: "brisk_walk",
						minutes: 30,
						intensity: "moderate",
						planItem: null,
					})
				}
			/>
			{h.pattern && (
				<Card>
					<h2 className="font-semibold text-muted-foreground text-sm">
						{t.health.pattern.title}
					</h2>
					<p className="mt-1 text-sm">
						{format(t.health.pattern.body, {
							after: fmt.kg(Math.round(h.pattern.afterActive * 10) / 10),
							other: fmt.kg(Math.round(h.pattern.other * 10) / 10),
						})}
					</p>
					<p className="mt-1 text-muted-foreground text-xs">
						{t.health.pattern.caveat}
					</p>
				</Card>
			)}
			<ActivitySheet
				key={logging ? `${logging.kind}:${logging.planItem}` : "none"}
				draft={logging}
				date={h.today}
				onClose={() => setLogging(null)}
			/>
			<ItemSheet
				health={h}
				item={menu}
				canStart={canStart}
				onClose={() => setMenu(null)}
				onLog={(q) => {
					setMenu(null);
					logFor(q);
				}}
				running={running.data}
				onRunChanged={runChanged}
			/>
		</>
	);
}

/**
 * Re-screen, light-plan and pregnancy reminders (§5.3–5.4). The action opens the matching
 * onboarding step; "Not now" hides this occurrence until the next one is due.
 */
function ReminderCards({ health: h }: { health: HealthDto }) {
	const t = useT();
	const [busy, setBusy] = useState<string | null>(null);
	async function dismiss(kind: string) {
		setBusy(kind);
		try {
			await api(`/api/reminders/${kind}/dismiss`, { body: {} });
			await refresh();
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(null);
		}
	}
	// A copy cached by an older build has no reminders.
	return (h.reminders ?? []).map((r) => {
		const m = t.health.reminders[r.kind];
		return (
			<Card key={r.key} className="border-primary/50" role="note">
				<h2 className="flex items-center gap-2 font-semibold">
					<Bell className="size-5 shrink-0 text-primary-ink" aria-hidden />
					{m.title}
				</h2>
				<p className="mt-1 text-sm">{m.body}</p>
				<div className="mt-3 flex gap-2">
					<Link
						to="/onboarding"
						search={{
							step: r.kind === "pregnancy" || r.kind === "birth" ? 3 : 2,
						}}
						className={buttonClass("primary", "md", "flex-1")}
					>
						{m.action}
					</Link>
					<Button
						variant="ghost"
						disabled={busy === r.kind}
						onClick={() => void dismiss(r.kind)}
					>
						{t.health.reminders.dismiss}
					</Button>
				</div>
			</Card>
		);
	});
}

function useStart(h: HealthDto) {
	const start = useStartPlanned();
	const t = useT();
	return (q: HealthQueueItem, plan: SessionPlan) =>
		start({
			plan,
			title: itemTitle(t, q),
			planItem: planItemOf(h, q),
			checkin: h.checkin,
		});
}

/** A first plan at one set each can be as quick as the short version: then there is no choice. */
const hasShorter = (p: HealthDto["sessions"][string]) =>
	p.short.minutes < p.full.minutes;

function NextUp({
	health: h,
	item,
	canStart,
	onLog,
	running,
	onRunChanged,
}: {
	health: HealthDto;
	item: HealthQueueItem;
	canStart: boolean;
	onLog: (q: HealthQueueItem, minutes?: number, easy?: boolean) => void;
	running: RunningDto | null;
	onRunChanged: () => void;
}) {
	const t = useT();
	const exercises = useExerciseMap();
	const start = useStart(h);
	const [rested, setRested] = useState(false);
	const [howTo, setHowTo] = useState<{ id: string; slot: string } | null>(null);
	const [harder, setHarder] = useState<string | null>(null);
	const plans = h.sessions[item.id];
	const short = h.welcomeBack || item.version === "short";
	const plan = plans ? (short ? plans.short : plans.full) : null;
	const adjust = h.adjust;
	// A run's options are on its own card (the same as on /run).
	const options: DayOption[] =
		adjust && adjust.level !== "normal" && item.kind !== "run"
			? adjust.options
			: [];

	function choose(o: DayOption) {
		if (o === "rest") return setRested(true);
		if (o === "easy_walk")
			return onLog({ ...item, modality: "brisk_walk", minutes: 15 }, 15, true);
		if (o === "easy_pace") return onLog(item, item.minutes, true);
		if (o === "half_minutes")
			return onLog(item, Math.max(5, Math.round(item.minutes / 2)));
		if (o === "walk_only")
			return onLog({ ...item, modality: "brisk_walk" }, item.minutes);
		if (o === "short_easy" && plans) return void start(item, plans.short);
		if (o === "as_planned") {
			if (item.kind === "aerobic") return onLog(item);
			if (plan) return void start(item, plan);
		}
	}

	// A run from the run plan: its own card (steps, watch, log, move); the pain check-in
	// prompts above pick it up once it's logged.
	const planned =
		item.kind === "run" && item.run
			? running?.week?.runs.find((r) => r.key === item.run?.key)
			: undefined;
	if (planned && running)
		return (
			<PlannedRunCard
				run={planned}
				running={running}
				heading={t.health.today.nextUp}
				onChanged={onRunChanged}
				onWalk={() => onLog({ ...item, modality: "brisk_walk" }, item.minutes)}
			/>
		);

	return (
		<Card className="border-primary">
			<HowToSheet
				exerciseId={howTo?.id ?? null}
				onOpenChange={(o) => !o && setHowTo(null)}
			>
				{howTo?.slot.includes("@") &&
					hasHarder(howTo.slot, howTo.id, h.noBarbell) && (
						<HarderButton
							onClick={() => {
								setHarder(howTo.slot);
								setHowTo(null);
							}}
						/>
					)}
			</HowToSheet>
			<HarderSheet slot={harder} onOpenChange={(o) => !o && setHarder(null)} />
			<p className="font-semibold text-primary-ink text-sm">
				{t.health.today.nextUp}
			</p>
			<h2 className="mt-1 font-bold text-2xl">{itemTitle(t, item)}</h2>
			<p className="text-muted-foreground text-sm">
				{format(t.health.today.minutes, {
					n: plan ? plan.minutes : item.minutes,
				})}
				{plan?.format === "circuit" &&
					` · ${format(t.health.today.circuit, { n: plan.rounds })}`}
			</p>
			{item.run?.note && (
				<p className="mt-2 text-muted-foreground text-sm">{item.run.note}</p>
			)}
			{plan && item.kind === "strength" && h.mode === "normal" && (
				<p className="mt-2 text-sm">
					{t.health.today.keepSome}
					{legsLead(plan) && ` ${t.health.today.gymWhy}`}
				</p>
			)}
			{plan && (
				<ul className="mt-2">
					{plan.exercises.map((e) => {
						const name = exercises.get(e.exerciseId)?.name ?? e.exerciseId;
						const amount = e.timed
							? format(t.health.logger.seconds, { n: e.target })
							: `${e.sets} × ${e.target}${e.loadKg != null ? ` · ${fmt.kg(e.loadKg)} kg` : ""}`;
						return (
							<li key={e.slot} className="text-sm">
								<HowToName
									name={name}
									label={`${format(t.exercises.howToOpen, { name })}, ${amount}`}
									className="my-0 w-full"
									onOpen={() => setHowTo({ id: e.exerciseId, slot: e.slot })}
								>
									<span className="min-w-0 flex-1 truncate font-medium underline decoration-muted-foreground/50 decoration-dotted underline-offset-4">
										{name}
									</span>
									<span className="shrink-0 text-muted-foreground tabular">
										{amount}
									</span>
								</HowToName>
							</li>
						);
					})}
				</ul>
			)}
			{rested ? (
				<p className="mt-4 font-medium text-sm">{t.health.adjust.rested}</p>
			) : options.length > 0 ? (
				<div className="mt-4 space-y-2">
					<p className="text-sm">
						{adjust?.level === "ill_rest"
							? t.health.adjust.ill_rest
							: adjust?.level === "ill_light"
								? t.health.adjust.ill_light
								: t.health.adjust.low}
					</p>
					{options.map((o, i) => (
						<Button
							key={o}
							variant={i === 0 ? "primary" : "secondary"}
							className="w-full"
							disabled={!canStart && (o === "short_easy" || o === "as_planned")}
							onClick={() => choose(o)}
						>
							{t.health.adjust.options[o]}
						</Button>
					))}
				</div>
			) : item.kind === "aerobic" ? (
				<Button
					variant="primary"
					size="lg"
					className="mt-4 w-full"
					onClick={() => onLog(item)}
				>
					<Footprints className="size-5" aria-hidden />
					{t.health.today.logIt}
				</Button>
			) : (
				canStart &&
				plans && (
					<div className="mt-4 flex flex-col gap-2">
						<Button
							variant="primary"
							size="lg"
							className="w-full"
							onClick={() => void start(item, short ? plans.short : plans.full)}
						>
							<Play className="size-5" aria-hidden />
							{t.health.today.start}
						</Button>
						{!short && hasShorter(plans) && h.profile.tenMinute && (
							<Button
								className="w-full"
								onClick={() => void start(item, plans.short)}
							>
								<Timer className="size-5" aria-hidden />
								{format(t.health.today.shortVersion, {
									n: plans.short.minutes,
								})}
							</Button>
						)}
					</div>
				)
			)}
		</Card>
	);
}

function Bar({
	label,
	value,
	text,
}: {
	label: string;
	value: number;
	text: string;
}) {
	return (
		<div>
			<div className="flex items-baseline justify-between text-sm">
				<span className="font-medium">{label}</span>
				<span className="text-muted-foreground tabular">{text}</span>
			</div>
			<div
				role="progressbar"
				aria-label={label}
				aria-valuetext={text}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={Math.round(Math.min(1, value) * 100)}
				className="mt-1 h-2.5 overflow-hidden rounded-full bg-muted"
			>
				<div
					className="h-full rounded-full bg-primary"
					style={{ width: `${Math.min(100, value * 100)}%` }}
				/>
			</div>
		</div>
	);
}

function Targets({ health: h }: { health: HealthDto }) {
	const t = useT();
	const g = h.targets;
	const p = h.progress;
	const ratio = (a: number, b: number) => (b > 0 ? a / b : 1);
	return (
		<section
			aria-labelledby="targets"
			className="space-y-3 rounded-2xl border bg-card p-4"
		>
			<h2 id="targets" className="font-semibold text-muted-foreground text-sm">
				{t.health.targets.title}
			</h2>
			<Bar
				label={t.health.targets.movement}
				value={ratio(p.movementMin, g.aerobicMin)}
				text={format(t.health.targets.movementOf, {
					done: fmt.int(p.movementMin),
					target: fmt.int(g.aerobicMin),
				})}
			/>
			<Bar
				label={t.health.targets.strength}
				value={ratio(p.strength, g.strengthN)}
				text={format(t.health.targets.countOf, {
					done: p.strength,
					target: g.strengthN,
				})}
			/>
			{g.mobilityN > 0 && (
				<Bar
					label={t.health.targets.mobility}
					value={ratio(p.mobility, g.mobilityN)}
					text={format(t.health.targets.countOf, {
						done: p.mobility,
						target: g.mobilityN,
					})}
				/>
			)}
			<p className="text-muted-foreground text-xs">
				{g.aerobicMin < 150
					? t.health.targets.guideline
					: t.health.targets.minimum}
			</p>
		</section>
	);
}

function WeekQueue({
	health: h,
	next,
	onMenu,
	running,
}: {
	health: HealthDto;
	next: string | null;
	onMenu: (q: HealthQueueItem) => void;
	running: RunningDto | null;
}) {
	const t = useT();
	const checkDue = new Set(running?.checkinsDue.map((c) => c.runId));
	const why = h.reasons
		.map((r) => t.health.reasons[r])
		.filter((x): x is string => !!x);
	return (
		<section aria-labelledby="week" className="rounded-2xl border bg-card">
			<h2
				id="week"
				className="px-4 pt-3 font-semibold text-muted-foreground text-sm"
			>
				{t.health.week.title}
			</h2>
			<ul className="divide-y">
				{h.queue.map((q) => {
					const off = q.status === "skipped" || q.dropped;
					return (
						<li key={q.id} className="flex min-h-14 items-center gap-3 pl-4">
							{q.done ? (
								<CheckCircle2
									className="size-5 shrink-0 text-success"
									aria-label={t.health.week.done}
								/>
							) : off ? (
								<MinusCircle
									className="size-5 shrink-0 text-muted-foreground"
									aria-label={
										q.dropped ? t.health.week.dropped : t.health.week.skipped
									}
								/>
							) : (
								<Circle
									className={cn(
										"size-5 shrink-0",
										q.id === next
											? "text-primary-ink"
											: "text-muted-foreground",
									)}
									aria-hidden
								/>
							)}
							<span className="min-w-0 flex-1 py-2">
								<span
									className={cn(
										"block truncate font-medium",
										off && "text-muted-foreground",
									)}
								>
									{itemTitle(t, q)}
									{q.extra && (
										<span className="ml-2 rounded bg-muted px-1.5 font-normal text-muted-foreground text-xs">
											{t.health.week.extra}
										</span>
									)}
								</span>
								<span className="block text-muted-foreground text-xs">
									{q.run?.runId && checkDue.has(q.run.runId)
										? t.health.today.runCheckinDue
										: q.run?.note && q.dropped
											? q.run.note
											: q.done
												? t.health.week.done
												: q.dropped
													? t.health.week.dropped
													: q.status === "skipped"
														? t.health.week.skipped
														: `${q.day === h.weekday ? t.health.today.today : t.health.weekdayLong[q.day]} · ${format(t.health.today.minutes, { n: h.sessions[q.id]?.full.minutes ?? (q.version === "short" ? 10 : q.minutes) })}`}
								</span>
							</span>
							{!q.done && (
								<button
									type="button"
									aria-label={`${itemTitle(t, q)}: ${t.workout.exerciseOptions}`}
									className="flex size-12 shrink-0 items-center justify-center text-muted-foreground"
									onClick={() => onMenu(q)}
								>
									<MoreHorizontal className="size-5" aria-hidden />
								</button>
							)}
						</li>
					);
				})}
			</ul>
			{h.mode !== "blocked" && <AddExtra health={h} />}
			{why.length > 0 && (
				<details className="px-4 pb-3 text-sm">
					<summary className="min-h-10 cursor-pointer py-2 font-medium text-primary-ink">
						{t.health.today.why}
					</summary>
					<ul className="list-disc space-y-1 pl-5 text-muted-foreground">
						{why.map((w) => (
							<li key={w}>{w}</li>
						))}
					</ul>
				</details>
			)}
		</section>
	);
}

/** Add a session on top of her week: strength, mobility or a walk, today or a later day. */
function AddExtra({ health: h }: { health: HealthDto }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [kind, setKind] = useState<"strength" | "mobility" | "aerobic" | null>(
		null,
	);
	const [day, setDay] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState<string | null>(null);
	const walk = h.queue.find((q) => q.kind === "aerobic")?.modality;
	const kinds = [
		["strength", t.health.targets.strength],
		["mobility", t.health.targets.mobility],
		["aerobic", t.health.activity.kinds[walk ?? "brisk_walk"]],
	] as const;
	const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => d >= h.weekday);
	// Never a second strength session on a day: one planned there (or done) takes the day.
	const strengthOn = new Set(
		h.queue
			.filter(
				(q) =>
					q.kind === "strength" &&
					(q.done || (q.status === "planned" && !q.dropped)),
			)
			.map((q) => q.day as number),
	);
	const close = () => {
		setOpen(false);
		setKind(null);
		setDay(null);
		setFailed(null);
	};
	async function add() {
		if (kind == null || day == null) return;
		setBusy(true);
		setFailed(null);
		try {
			await api("/api/week/items", { method: "POST", body: { kind, day } });
			await refresh();
			close();
		} catch (e) {
			setFailed(
				e instanceof ApiError && e.status === 409 && kind === "strength"
					? t.health.week.addStrengthTaken
					: t.health.week.addFailed,
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			<div className="px-2 pb-2">
				<Button
					variant="ghost"
					className="w-full"
					onClick={() => setOpen(true)}
				>
					<Plus className="size-5" aria-hidden />
					{t.health.week.add}
				</Button>
			</div>
			<Sheet
				open={open}
				onOpenChange={(o) => !o && close()}
				title={t.health.week.addTitle}
				description={t.health.week.addBody}
			>
				<div className="space-y-4">
					<fieldset>
						<legend className="mb-2 font-medium text-sm">
							{t.health.week.addKind}
						</legend>
						<div className="flex flex-wrap gap-1.5">
							{kinds.map(([k, label]) => (
								<Chip
									key={k}
									active={kind === k}
									onClick={() => {
										setKind(k);
										if (k === "strength" && day != null && strengthOn.has(day))
											setDay(null);
									}}
								>
									{label}
								</Chip>
							))}
						</div>
					</fieldset>
					<fieldset>
						<legend className="mb-2 font-medium text-sm">
							{t.health.week.addDay}
						</legend>
						<div className="flex flex-wrap gap-1.5">
							{days.map((d) => (
								<Chip
									key={d}
									active={day === d}
									disabled={kind === "strength" && strengthOn.has(d)}
									className="min-w-12 px-2 capitalize disabled:opacity-40"
									onClick={() => setDay(d)}
								>
									{d === h.weekday
										? t.health.today.today
										: t.health.weekday[d as Weekday]}
								</Chip>
							))}
						</div>
					</fieldset>
					{failed && <p className="text-destructive text-sm">{failed}</p>}
					<Button
						variant="primary"
						className="w-full"
						disabled={kind == null || day == null || busy}
						onClick={() => void add()}
					>
						{t.health.week.addDo}
					</Button>
				</div>
			</Sheet>
		</>
	);
}

function ItemSheet({
	health: h,
	item,
	canStart,
	onClose,
	onLog,
	running,
	onRunChanged,
}: {
	health: HealthDto;
	item: HealthQueueItem | null;
	canStart: boolean;
	onClose: () => void;
	onLog: (q: HealthQueueItem) => void;
	running: RunningDto | null;
	onRunChanged: () => void;
}) {
	const t = useT();
	const start = useStart(h);
	const [busy, setBusy] = useState(false);
	const plans = item ? h.sessions[item.id] : undefined;
	async function patch(body: Record<string, unknown>) {
		if (!item) return;
		setBusy(true);
		try {
			await api(`/api/week/items/${item.id}`, { method: "PATCH", body });
			await refresh();
			onClose();
		} finally {
			setBusy(false);
		}
	}
	async function remove() {
		if (!item) return;
		setBusy(true);
		try {
			await api(`/api/week/items/${item.id}`, { method: "DELETE" });
			await refresh();
			onClose();
		} finally {
			setBusy(false);
		}
	}
	const days = h.profile.days.filter((d) => d >= h.weekday);
	const planned =
		item?.kind === "run" && item.run
			? running?.week?.runs.find((r) => r.key === item.run?.key)
			: undefined;
	return (
		<Sheet
			open={item != null}
			onOpenChange={(o) => !o && onClose()}
			title={item ? itemTitle(t, item) : ""}
		>
			{item && (
				<div className="space-y-4">
					{item.run?.note && (
						<p className="text-muted-foreground text-sm">{item.run.note}</p>
					)}
					{item.kind === "run" ? (
						<>
							{/* The run plan's card: the same minutes, options and actions as /run. */}
							{planned && running && (
								<PlannedRunCard
									run={planned}
									running={running}
									heading={
										planned.day === running.today
											? t.run.todayRun
											: t.run.nextRun
									}
									onChanged={() => {
										onRunChanged();
										onClose();
									}}
									onWalk={() => onLog({ ...item, modality: "brisk_walk" })}
								/>
							)}
							{/* Runs keep the run plan's days and rules: moved there. */}
							<Link
								to="/run"
								className={buttonClass(
									planned && running ? "secondary" : "primary",
									"md",
									"w-full",
								)}
							>
								<Footprints className="size-5" aria-hidden />
								{t.health.today.runOpen}
							</Link>
						</>
					) : item.kind === "aerobic" ? (
						<Button
							variant="primary"
							className="w-full"
							onClick={() => onLog(item)}
						>
							<Footprints className="size-5" aria-hidden />
							{t.health.today.logIt}
						</Button>
					) : (
						canStart &&
						plans &&
						item.status === "planned" && (
							<div className="flex flex-col gap-2">
								<Button
									variant="primary"
									className="w-full"
									onClick={() => void start(item, plans.full)}
								>
									<Play className="size-5" aria-hidden />
									{t.health.today.start}
								</Button>
								{hasShorter(plans) && (
									<Button
										className="w-full"
										onClick={() => void start(item, plans.short)}
									>
										<Timer className="size-5" aria-hidden />
										{format(t.health.today.shortVersion, {
											n: plans.short.minutes,
										})}
									</Button>
								)}
							</div>
						)
					)}
					{!item.run &&
						!item.extra &&
						item.status === "planned" &&
						days.length > 1 && (
							<fieldset>
								<legend className="mb-2 font-medium text-sm">
									{t.health.week.moveTo}
								</legend>
								<div className="flex flex-wrap gap-1.5">
									{days.map((d) => (
										<Chip
											key={d}
											active={item.day === d}
											disabled={busy}
											className="min-w-12 px-2 capitalize"
											onClick={() => void patch({ day: d })}
										>
											{t.health.weekday[d]}
										</Chip>
									))}
								</div>
							</fieldset>
						)}
					{item.extra ? (
						<Button
							variant="ghost"
							className="w-full"
							disabled={busy}
							onClick={() => void remove()}
						>
							<X className="size-5" aria-hidden />
							{t.health.week.remove}
						</Button>
					) : (
						!item.run && (
							<Button
								variant="ghost"
								className="w-full"
								disabled={busy}
								onClick={() =>
									void patch({
										status: item.status === "skipped" ? "planned" : "skipped",
									})
								}
							>
								{item.status === "skipped"
									? t.health.today.unskip
									: t.health.today.skip}
							</Button>
						)
					)}
				</div>
			)}
		</Sheet>
	);
}

const SCALE = [1, 2, 3, 4, 5] as const;

function Scale({
	label,
	anchors,
	value,
	onChange,
}: {
	label: string;
	anchors: readonly string[];
	value: number | null;
	onChange: (v: number) => void;
}) {
	return (
		<fieldset>
			<legend className="mb-1.5 font-medium text-sm">{label}</legend>
			<div
				role="radiogroup"
				aria-label={label}
				className="grid grid-cols-5 gap-1.5"
			>
				{SCALE.map((n) => (
					// biome-ignore lint/a11y/useSemanticElements: a 1–5 tap scale acting as radios
					<button
						key={n}
						type="button"
						role="radio"
						aria-checked={value === n}
						aria-label={`${n}${n === 1 ? ` ${anchors[0]}` : n === 3 ? ` ${anchors[1]}` : n === 5 ? ` ${anchors[2]}` : ""}`}
						onClick={() => onChange(n)}
						className={cn(
							"min-h-12 rounded-xl font-bold text-lg",
							value === n
								? "bg-primary text-primary-foreground"
								: "bg-muted text-foreground",
						)}
					>
						{n}
					</button>
				))}
			</div>
			<div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
				<span>{anchors[0]}</span>
				<span>{anchors[1]}</span>
				<span>{anchors[2]}</span>
			</div>
		</fieldset>
	);
}

function CheckinCard({ health: h }: { health: HealthDto }) {
	const t = useT();
	const c = t.health.checkin;
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState<Partial<DailyCheckin>>(
		() => h.checkin ?? { ill: "none" },
	);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	if (h.checkin && !editing)
		return (
			<Card className="flex items-center gap-3 py-3">
				<CheckCircle2 className="size-5 shrink-0 text-success" aria-hidden />
				<span className="min-w-0 flex-1">
					<span className="block font-medium text-sm">{c.saved}</span>
					<span className="block text-muted-foreground text-xs tabular">
						{format(c.summary, {
							energy: h.checkin.energy,
							mood: h.checkin.mood,
							sleep: h.checkin.sleep,
						})}
					</span>
				</span>
				<Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
					{c.edit}
				</Button>
			</Card>
		);
	const ready =
		draft.energy != null && draft.mood != null && draft.sleep != null;
	async function save() {
		setBusy(true);
		setFailed(false);
		try {
			await api("/api/checkins", {
				method: "PUT",
				body: { ...draft, ill: draft.ill ?? "none", date: h.today },
			});
			await refresh();
			setEditing(false);
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Card className="space-y-4">
			<h2 className="font-bold text-lg">{c.title}</h2>
			<Scale
				label={c.energy}
				anchors={c.anchors.energy}
				value={draft.energy ?? null}
				onChange={(energy) => setDraft((d) => ({ ...d, energy }))}
			/>
			<Scale
				label={c.mood}
				anchors={c.anchors.mood}
				value={draft.mood ?? null}
				onChange={(mood) => setDraft((d) => ({ ...d, mood }))}
			/>
			<Scale
				label={c.sleep}
				anchors={c.anchors.sleep}
				value={draft.sleep ?? null}
				onChange={(sleep) => setDraft((d) => ({ ...d, sleep }))}
			/>
			<fieldset>
				<legend className="mb-1.5 font-medium text-sm">{c.ill}</legend>
				<Segmented
					label={c.ill}
					value={draft.ill ?? "none"}
					onChange={(ill) => setDraft((d) => ({ ...d, ill }))}
					options={(["none", "above_neck", "below_neck_or_fever"] as const).map(
						(v) => ({ value: v, label: c.illOptions[v] }),
					)}
				/>
			</fieldset>
			{failed && (
				<p role="alert" className="text-destructive text-sm">
					{t.health.onboarding.saveFailed}
				</p>
			)}
			<Button
				variant="primary"
				className="w-full"
				disabled={!ready || busy}
				onClick={() => void save()}
			>
				{c.save}
			</Button>
		</Card>
	);
}

function Activities({
	health: h,
	onAdd,
}: {
	health: HealthDto;
	onAdd: () => void;
}) {
	const t = useT();
	const [busy, setBusy] = useState<string | null>(null);
	async function remove(id: string) {
		setBusy(id);
		try {
			await api(`/api/activities/${id}`, { method: "DELETE" });
			await refresh();
		} finally {
			setBusy(null);
		}
	}
	return (
		<section aria-labelledby="moved" className="rounded-2xl border bg-card">
			{h.activities.length > 0 && (
				<>
					<h2
						id="moved"
						className="px-4 pt-3 font-semibold text-muted-foreground text-sm"
					>
						{t.health.activity.logged}
					</h2>
					<ul className="divide-y">
						{h.activities.map((a) => (
							<li key={a.id} className="flex min-h-12 items-center gap-3 pl-4">
								<Footprints
									className="size-5 shrink-0 text-primary-ink"
									aria-hidden
								/>
								<span className="min-w-0 flex-1 text-sm">
									<span className="font-medium">
										{t.health.activity.kinds[a.kind]}
									</span>
									<span className="text-muted-foreground">
										{" · "}
										{format(t.health.today.minutes, { n: a.minutes })}
										{" · "}
										{fmt.date(Date.parse(`${a.date}T12:00:00Z`), {
											weekday: "short",
										})}
									</span>
								</span>
								<button
									type="button"
									aria-label={`${t.health.activity.delete}: ${t.health.activity.kinds[a.kind]}`}
									disabled={busy === a.id}
									className="flex size-12 shrink-0 items-center justify-center text-muted-foreground"
									onClick={() => void remove(a.id)}
								>
									<Trash2 className="size-4" aria-hidden />
								</button>
							</li>
						))}
					</ul>
				</>
			)}
			<button
				type="button"
				onClick={onAdd}
				className="flex min-h-12 w-full items-center justify-center gap-2 font-semibold text-primary-ink"
			>
				<Plus className="size-5" aria-hidden />
				{t.health.activity.add}
			</button>
		</section>
	);
}

export function ActivitySheet({
	draft,
	date,
	onClose,
}: {
	draft: ActivityDraft | null;
	date: string;
	onClose: () => void;
}) {
	const t = useT();
	const a = t.health.activity;
	const [d, setD] = useState<ActivityDraft | null>(draft);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	async function save() {
		if (!d) return;
		setBusy(true);
		setFailed(false);
		try {
			await api("/api/activities", { method: "POST", body: { ...d, date } });
			await refresh();
			onClose();
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Sheet
			open={draft != null}
			onOpenChange={(o) => !o && onClose()}
			title={a.title}
		>
			{d && (
				<div className="space-y-4">
					<Field label={a.kind}>
						<div className="flex flex-wrap gap-1.5">
							{ACTIVITY_KINDS.map((k) => (
								<Chip
									key={k}
									active={d.kind === k}
									onClick={() =>
										setD({ ...d, kind: k, intensity: DEFAULT_INTENSITY[k] })
									}
								>
									{a.kinds[k]}
								</Chip>
							))}
						</div>
					</Field>
					<Field label={a.minutes}>
						<input
							className={inputClass}
							inputMode="numeric"
							aria-label={a.minutes}
							value={d.minutes || ""}
							onChange={(e) => {
								const n = Number(e.target.value.replace(/\D/g, ""));
								setD({ ...d, minutes: Math.min(600, n) });
							}}
						/>
					</Field>
					<Field label={a.intensity}>
						<Segmented
							label={a.intensity}
							value={d.intensity}
							onChange={(intensity) => setD({ ...d, intensity })}
							options={(["easy", "moderate", "vigorous"] as const).map((v) => ({
								value: v,
								label: a.intensities[v],
							}))}
						/>
						<p className="mt-1.5 text-muted-foreground text-xs">
							{a.intensityHint}
						</p>
					</Field>
					{failed && (
						<p role="alert" className="text-destructive text-sm">
							{t.health.onboarding.saveFailed}
						</p>
					)}
					<Button
						variant="primary"
						className="w-full"
						disabled={busy || d.minutes < 1}
						onClick={() => void save()}
					>
						{a.save}
					</Button>
				</div>
			)}
		</Sheet>
	);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<fieldset>
			<legend className="mb-1.5 font-medium text-sm">{label}</legend>
			{children}
		</fieldset>
	);
}

/** Today's prompt for an account that hasn't picked a goal yet. */
export function GoalPrompt() {
	const t = useT();
	return (
		<Card>
			<h2 className="font-bold text-lg">{t.health.goal.title}</h2>
			<p className="mt-1 text-muted-foreground text-sm">
				{t.health.goal.intro}
			</p>
			<Link
				to="/onboarding"
				className="mt-3 inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-primary px-4 font-semibold text-primary-foreground"
			>
				{t.health.onboarding.title}
			</Link>
		</Card>
	);
}

/** Save edited Health & energy answers (the server stamps the dates). */
export async function saveHealthProfile(p: HealthDto["profile"]) {
	const { onboardedAt: _o, ...rest } = p;
	const { at: _a, ...screen } = p.screen;
	await api("/api/goal", {
		method: "PUT",
		body: { goal: "health", health: { ...rest, screen } },
	});
	await refresh();
}
