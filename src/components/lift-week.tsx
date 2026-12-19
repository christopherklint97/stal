import { Link } from "@tanstack/react-router";
import {
	CheckCircle2,
	Dumbbell,
	Footprints,
	Moon,
	Play,
	Plus,
	PlusCircle,
	Sparkles,
	X,
	XCircle,
} from "lucide-react";
import { useState } from "react";
import {
	defaultLiftWeekdays,
	type LiftWeek,
	type LiftWeekDay,
	liftWeek,
	moveLiftDay,
} from "#/engine/lift-week.ts";
import { dayOf, isoOf, localDay, weekday } from "#/engine/run/days.ts";
import { format, useT } from "#/i18n/index.ts";
import { ApiError, api } from "#/lib/api.ts";
import type { ProgrammeDto, RoutineDto, RunningDto } from "#/lib/api-types.ts";
import { refresh } from "#/lib/app-store.ts";
import { extraPlanItem } from "#/lib/extra.ts";
import { cn } from "#/lib/utils.ts";
import { dayLabel } from "./run.tsx";
import { Button, Card, Chip, Sheet } from "./ui.tsx";

const deviceTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** This week's lifting days and the next session, from the cached programme (offline too). */
export function liftWeekOf(programme: ProgrammeDto, now: number): LiftWeek {
	const s = programme.schedule;
	const standing = s?.weekdays ?? defaultLiftWeekdays(programme.daysPerWeek);
	const done =
		programme.recent?.map((r) => ({
			day: dayOf(r.date),
			id: r.id,
			title: r.title,
			extra: r.extra,
		})) ??
		programme.sessions.flatMap((p) =>
			p.doneSessionId && p.doneOn
				? [{ day: dayOf(p.doneOn), id: p.doneSessionId, title: p.name }]
				: [],
		);
	return liftWeek({
		today: localDay(now, deviceTz()),
		startDay: dayOf(programme.startDate),
		weekdaysFor: (w) => s?.weeks[isoOf(w)] ?? standing,
		done,
		next: programme.sessions
			.filter((p) => !p.doneSessionId)
			.sort((a, b) => a.week - b.week || a.day - b.day)
			.map((p) => ({ id: p.id, name: p.name })),
	});
}

/** This week's runs by day, from the run plan (none without one). */
export function runDays(
	running: RunningDto | null,
	week: number,
): Map<number, { done: boolean }> {
	const out = new Map<number, { done: boolean }>();
	if (running?.week?.start !== week) return out;
	for (const r of running.week.runs)
		if (r.day != null && r.status !== "blocked")
			out.set(r.day, {
				done: r.status === "done" || Boolean(out.get(r.day)?.done),
			});
	return out;
}

/** Done today, or a rest day: what's next, and on a rest day a way to train anyway. */
export function TodayStatus({
	week,
	programme,
	runToday,
	onTrainAnyway,
}: {
	week: LiftWeek;
	programme: ProgrammeDto;
	runToday: boolean;
	onTrainAnyway: (() => void) | null;
}) {
	const t = useT();
	const today = week.today;
	const done =
		today.status === "done"
			? (programme.recent ?? []).filter((r) => dayOf(r.date) === today.day)
			: [];
	const next = week.next && (
		<p className="mt-2 font-medium">
			{format(t.today.nextOn, {
				name: week.next.name,
				day: dayLabel(week.next.day, { weekday: "long" }),
			})}
		</p>
	);
	return (
		<Card>
			{today.status === "done" ? (
				<>
					<p className="flex items-center gap-2 font-semibold text-sm text-success">
						<CheckCircle2 className="size-5" aria-hidden />
						{t.today.doneToday}
					</p>
					<ul className="mt-2 space-y-1">
						{done.map((r) => (
							<li key={r.id} className="flex items-baseline gap-2">
								<span className="min-w-0 flex-1">
									<span className="block truncate font-bold text-xl">
										{r.title}
									</span>
									<span className="block text-muted-foreground text-sm">
										{format(t.common.exercises, { n: r.exercises })} ·{" "}
										{format(t.workout.setsDone, { n: r.sets })} · {r.minutes}{" "}
										min
									</span>
								</span>
								<Link
									to="/history/$id"
									params={{ id: r.id }}
									className="text-primary-ink text-sm"
								>
									{t.today.view}
								</Link>
							</li>
						))}
					</ul>
					{next}
				</>
			) : (
				<>
					<h2 className="flex items-center gap-2 font-bold text-2xl">
						<Moon className="size-6 text-primary-ink" aria-hidden />
						{t.today.restDay}
					</h2>
					{next}
					<p className="mt-2 flex gap-2 text-muted-foreground text-sm">
						<Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
						{runToday ? t.today.restRun : t.today.restBody}
					</p>
				</>
			)}
			{onTrainAnyway && (
				<Button className="mt-4 w-full" onClick={onTrainAnyway}>
					{t.today.trainAnyway}
				</Button>
			)}
		</Card>
	);
}

/**
 * Mon–Sun: lifting, running and rest days with done and missed marks. A planned session can be
 * moved to a free day this week; the server re-checks the run plan's rules.
 */
export function WeekStrip({
	week,
	programme,
	runs,
	onMoved,
}: {
	week: LiftWeek;
	programme: ProgrammeDto;
	runs: Map<number, { done: boolean }>;
	onMoved: () => void;
}) {
	const t = useT();
	const [moving, setMoving] = useState<LiftWeekDay | null>(null);
	const [adding, setAdding] = useState(false);
	const today = week.today.day;
	// A planned session from today on, or one missed earlier this week (a lifting day that
	// passed without a workout), moves to a free day from today on.
	const movable = (d: LiftWeekDay) =>
		(d.status === "planned" && d.day >= today) || d.status === "missed";
	const free = week.days.filter((d) => d.day >= today && d.status === "rest");
	const extras = (programme.extras ?? []).map((x) => ({
		...x,
		day: dayOf(x.date),
	}));
	return (
		<section
			aria-labelledby="week-plan"
			className="rounded-2xl border bg-card px-2 pt-3 pb-2"
		>
			<h2
				id="week-plan"
				className="px-2 font-semibold text-muted-foreground text-sm"
			>
				{t.today.weekPlan}
			</h2>
			<ol className="mt-2 grid grid-cols-7 gap-1">
				{week.days.map((d) => {
					const run = runs.get(d.day);
					const lift = d.status !== "rest";
					const extra = extras.find((x) => x.day === d.day && !x.doneSessionId);
					const label = [
						dayLabel(d.day, { weekday: "long" }),
						d.day === today ? t.today.todayMark : null,
						lift ? `${t.today.lift}${d.name ? `: ${d.name}` : ""}` : null,
						run ? t.today.run : null,
						extra ? format(t.today.extraName, { name: extra.name }) : null,
						!lift && !run && !extra ? t.today.rest : null,
						d.status === "done" ? t.today.done : null,
						d.status === "missed" ? t.today.missed : null,
					]
						.filter(Boolean)
						.join(", ");
					const body = (
						<>
							<span className="font-medium text-[11px] text-muted-foreground uppercase">
								{dayLabel(d.day, { weekday: "narrow" })}
							</span>
							<span className="tabular font-semibold text-sm">
								{dayLabel(d.day, { day: "numeric" })}
							</span>
							<span className="flex h-5 items-center gap-0.5" aria-hidden>
								{lift && (
									<Dumbbell
										className={cn(
											"size-4",
											d.status === "missed"
												? "text-muted-foreground"
												: "text-primary-ink",
										)}
									/>
								)}
								{run && <Footprints className="size-4 text-primary-ink" />}
								{extra && <PlusCircle className="size-4 text-primary-ink" />}
								{!lift && !run && !extra && (
									<Moon className="size-3.5 text-muted-foreground" />
								)}
							</span>
							<span className="flex h-4 items-center" aria-hidden>
								{(d.status === "done" || run?.done) && (
									<CheckCircle2 className="size-4 text-success" />
								)}
								{d.status === "missed" && (
									<XCircle className="size-4 text-muted-foreground" />
								)}
							</span>
						</>
					);
					const cell = cn(
						"flex w-full flex-col items-center gap-0.5 rounded-xl py-1.5",
						d.day === today && "ring-2 ring-primary",
						d.status === "done" && "bg-success-soft",
						d.status === "planned" && "bg-muted",
						d.day < today && d.status !== "done" && "opacity-60",
					);
					return (
						<li key={d.day}>
							{movable(d) ? (
								<button
									type="button"
									aria-label={label}
									className={cell}
									onClick={() => setMoving(d)}
								>
									{body}
								</button>
							) : (
								<div role="img" aria-label={label} className={cell}>
									{body}
								</div>
							)}
						</li>
					);
				})}
			</ol>
			<p className="px-2 pt-2 text-muted-foreground text-xs">
				{programme.schedule && !programme.schedule.fixed
					? format(t.today.defaultDays, { n: programme.daysPerWeek })
					: t.today.weekHint}
			</p>
			{extras.length > 0 && (
				<ul aria-label={t.today.extras} className="mt-2 divide-y border-t">
					{extras.map((x) => (
						<ExtraRow
							key={x.id}
							extra={x}
							past={x.day < today}
							onRemoved={onMoved}
						/>
					))}
				</ul>
			)}
			{programme.extras && (
				<Button
					variant="ghost"
					className="mt-1 w-full"
					onClick={() => setAdding(true)}
				>
					<Plus className="size-5" aria-hidden />
					{t.today.extraAdd}
				</Button>
			)}
			<MoveSheet
				from={moving}
				missed={moving != null && moving.day < today}
				free={free}
				standing={programme.schedule?.weekdays ?? null}
				onClose={() => setMoving(null)}
				onMoved={onMoved}
			/>
			<ExtraSheet
				open={adding}
				programme={programme}
				days={week.days.filter((d) => d.day >= today).map((d) => d.day)}
				taken={new Set(extras.map((x) => x.day))}
				onClose={() => setAdding(false)}
				onAdded={onMoved}
			/>
		</section>
	);
}

type ExtraDay = NonNullable<ProgrammeDto["extras"]>[number] & { day: number };

/** One extra workout of the week: its day and session, done, or one to take back. */
function ExtraRow({
	extra: x,
	past,
	onRemoved,
}: {
	extra: ExtraDay;
	past: boolean;
	onRemoved: () => void;
}) {
	const t = useT();
	const [busy, setBusy] = useState(false);
	async function remove() {
		setBusy(true);
		try {
			await api(`/api/programme/extras/${x.id}`, { method: "DELETE" });
			await refresh();
			onRemoved();
		} catch {
			// The next refresh shows it as it is.
		} finally {
			setBusy(false);
		}
	}
	return (
		<li className="flex min-h-12 items-center gap-2 pl-2">
			{x.doneSessionId ? (
				<CheckCircle2
					className="size-4 shrink-0 text-success"
					aria-label={t.today.done}
				/>
			) : (
				<PlusCircle className="size-4 shrink-0 text-primary-ink" aria-hidden />
			)}
			<span className="min-w-0 flex-1 truncate text-sm">
				<span className="font-medium capitalize">
					{dayLabel(x.day, { weekday: "short" })}
				</span>{" "}
				· {format(t.today.extraName, { name: x.name })}
			</span>
			{!x.doneSessionId && !past && (
				<button
					type="button"
					aria-label={format(t.today.extraRemove, { name: x.name })}
					disabled={busy}
					className="flex size-11 shrink-0 items-center justify-center text-muted-foreground"
					onClick={() => void remove()}
				>
					<X className="size-4" aria-hidden />
				</button>
			)}
		</li>
	);
}

/** Today's extra workout, on top of the plan: start it like a planned session. */
export function ExtraToday({
	programme,
	today,
	canStart,
	onStart,
}: {
	programme: ProgrammeDto;
	today: number;
	canStart: boolean;
	onStart: (routine: RoutineDto, title: string, planItem: string) => void;
}) {
	const t = useT();
	const extras = (programme.extras ?? []).filter(
		(x) => dayOf(x.date) === today && !x.doneSessionId,
	);
	return extras.map((x) => {
		const routine = programme.sessions.find((s) => s.id === x.routineId);
		return (
			<Card key={x.id}>
				<p className="flex items-center gap-2 font-semibold text-primary-ink text-sm">
					<PlusCircle className="size-4" aria-hidden />
					{t.today.extraToday}
				</p>
				<h2 className="mt-1 font-bold text-xl">{x.name}</h2>
				<p className="mt-1 text-muted-foreground text-sm">
					{t.today.extraBody}
				</p>
				{canStart && routine && (
					<Button
						className="mt-4 w-full"
						onClick={() =>
							onStart(
								routine,
								format(t.today.extraName, { name: x.name }),
								extraPlanItem(x.id),
							)
						}
					>
						<Play className="size-5" aria-hidden />
						{t.today.start}
					</Button>
				)}
			</Card>
		);
	});
}

/** Add an extra workout: a day from today on, and one of the programme week's sessions. */
function ExtraSheet({
	open,
	programme,
	days,
	taken,
	onClose,
	onAdded,
}: {
	open: boolean;
	programme: ProgrammeDto;
	days: number[];
	/** Days that already have an extra workout. */
	taken: ReadonlySet<number>;
	onClose: () => void;
	onAdded: () => void;
}) {
	const t = useT();
	const [day, setDay] = useState<number | null>(null);
	const [slot, setSlot] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState<string | null>(null);
	const [warnings, setWarnings] = useState<string[]>([]);
	const [held, setHeld] = useState<string[] | null>(null);
	const next = programme.sessions.find((s) => !s.doneSessionId);
	const week = next?.week ?? programme.weeks.at(-1)?.week ?? 1;
	const options = programme.sessions
		.filter((s) => s.week === week)
		.sort((a, b) => a.day - b.day);
	const close = () => {
		setDay(null);
		setSlot(null);
		setFailed(null);
		setWarnings([]);
		setHeld(null);
		onClose();
	};
	async function add(confirm?: string[]) {
		if (day == null || slot == null) return;
		setBusy(true);
		setFailed(null);
		try {
			await api("/api/programme/extras", {
				method: "POST",
				body: { date: isoOf(day), slot, confirm },
			});
			await refresh();
			onAdded();
			close();
		} catch (e) {
			const hold = e instanceof ApiError && e.status === 409 ? e.data : null;
			if (isHold(hold)) {
				setWarnings(hold.clashes);
				setHeld(hold.signatures);
			} else
				setFailed(
					e instanceof ApiError && e.status === 409
						? t.today.extraTaken
						: t.today.extraFailed,
				);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Sheet
			open={open}
			onOpenChange={(o) => !o && close()}
			title={t.today.extraAddTitle}
			description={t.today.extraAddBody}
		>
			{warnings.length > 0 ? (
				<div className="space-y-3">
					<p className="font-semibold">{t.today.extraClash}</p>
					<ul className="list-disc space-y-1 pl-5 text-sm">
						{warnings.map((w) => (
							<li key={w}>{w}</li>
						))}
					</ul>
					{failed && <p className="text-destructive text-sm">{failed}</p>}
					<div className="grid gap-2">
						<Button className="w-full" onClick={close}>
							{t.today.extraKeep}
						</Button>
						<Button
							className="w-full"
							disabled={busy || !held}
							onClick={() => held && void add(held)}
						>
							{t.today.extraAnyway}
						</Button>
					</div>
				</div>
			) : (
				<div className="space-y-4">
					<fieldset>
						<legend className="mb-2 font-medium text-sm">
							{t.today.extraDay}
						</legend>
						<div className="flex flex-wrap gap-1.5">
							{days.map((d) => (
								<Chip
									key={d}
									active={day === d}
									disabled={taken.has(d)}
									className="min-w-12 px-2 capitalize disabled:opacity-40"
									onClick={() => setDay(d)}
								>
									{dayLabel(d, { weekday: "short" })}
								</Chip>
							))}
						</div>
					</fieldset>
					<fieldset>
						<legend className="mb-2 font-medium text-sm">
							{t.today.extraWhich}
						</legend>
						<div className="grid gap-1.5">
							{options.map((s) => (
								<Chip
									key={s.id}
									active={slot === s.day}
									className="flex items-center justify-between gap-2 rounded-xl text-left"
									onClick={() => setSlot(s.day)}
								>
									<span className="truncate">{s.name}</span>
									{s.id === next?.id && (
										<span
											className={cn(
												"shrink-0 font-normal text-xs",
												slot === s.day
													? "text-primary-foreground"
													: "text-muted-foreground",
											)}
										>
											{t.today.extraNext}
										</span>
									)}
								</Chip>
							))}
						</div>
					</fieldset>
					{failed && <p className="text-destructive text-sm">{failed}</p>}
					<Button
						variant="primary"
						className="w-full"
						disabled={day == null || slot == null || busy}
						onClick={() => void add()}
					>
						{t.today.extraDo}
					</Button>
				</div>
			)}
		</Sheet>
	);
}

function MoveSheet({
	from,
	missed,
	free,
	standing,
	onClose,
	onMoved,
}: {
	from: LiftWeekDay | null;
	/** A session missed earlier this week: it moves for this week only. */
	missed: boolean;
	free: LiftWeekDay[];
	/** His standing weekdays: an "every week" move is made on these. */
	standing: number[] | null;
	onClose: () => void;
	onMoved: () => void;
}) {
	const t = useT();
	const [to, setTo] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [warnings, setWarnings] = useState<string[]>([]);
	/** A move that creates a hard clash with the run plan, waiting for "Move anyway". */
	const [held, setHeld] = useState<{
		every: boolean;
		signatures: string[];
	} | null>(null);
	// "Every week" moves his standing days: not from a day moved here only this week, nor onto
	// a day that is a lifting day in his usual week.
	const everyOff =
		from == null || to == null || !standing
			? null
			: standing.includes(weekday(to))
				? t.today.moveStandingTaken
				: moveLiftDay(standing, from.day, to) == null
					? t.today.moveOneOff
					: null;
	const close = () => {
		setTo(null);
		setFailed(false);
		setWarnings([]);
		setHeld(null);
		onClose();
	};
	async function move(every: boolean, confirm?: string[]) {
		if (!from || to == null) return;
		setBusy(true);
		setFailed(false);
		try {
			await api("/api/programme/schedule", {
				method: "PUT",
				body: { from: isoOf(from.day), to: isoOf(to), every, confirm },
			});
			await refresh();
			onMoved();
			close();
		} catch (e) {
			// Held (409): the clashes it would create, to confirm as shown (again if they changed).
			const hold = e instanceof ApiError && e.status === 409 ? e.data : null;
			if (isHold(hold)) {
				setWarnings(hold.clashes);
				setHeld({ every, signatures: hold.signatures });
			} else setFailed(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Sheet
			open={from != null}
			onOpenChange={(o) => !o && close()}
			title={
				missed
					? t.today.moveMissedTitle
					: format(t.today.moveTitle, { name: from?.name ?? "" })
			}
			description={missed ? t.today.moveMissedBody : t.today.moveBody}
		>
			{warnings.length > 0 ? (
				<div className="space-y-3">
					<p className="font-semibold">{t.today.moveClash}</p>
					<ul className="list-disc space-y-1 pl-5 text-sm">
						{warnings.map((w) => (
							<li key={w}>{w}</li>
						))}
					</ul>
					{failed && (
						<p className="text-destructive text-sm">{t.today.moveFailed}</p>
					)}
					<div className="grid gap-2">
						<Button className="w-full" onClick={close}>
							{t.today.moveKeep}
						</Button>
						<Button
							className="w-full"
							disabled={busy || !held}
							onClick={() => held && void move(held.every, held.signatures)}
						>
							{t.today.moveAnyway}
						</Button>
					</div>
				</div>
			) : (
				<div className="space-y-4">
					<div className="flex flex-wrap gap-2">
						{free.map((d) => (
							<Button
								key={d.day}
								variant={to === d.day ? "primary" : undefined}
								aria-pressed={to === d.day}
								onClick={() => setTo(d.day)}
							>
								{dayLabel(d.day, { weekday: "long" })}
							</Button>
						))}
					</div>
					{failed && (
						<p className="text-destructive text-sm">{t.today.moveFailed}</p>
					)}
					{missed ? (
						<Button
							variant="primary"
							className="w-full"
							disabled={to == null || busy}
							onClick={() => void move(false)}
						>
							{t.today.moveMissedDo}
						</Button>
					) : (
						<div className="grid gap-2">
							<Button
								disabled={to == null || busy}
								onClick={() => void move(false)}
							>
								{t.today.moveThisWeek}
							</Button>
							<Button
								variant="primary"
								disabled={to == null || everyOff != null || busy}
								onClick={() => void move(true)}
							>
								{t.today.moveEvery}
							</Button>
							{everyOff && (
								<p className="text-muted-foreground text-xs">{everyOff}</p>
							)}
						</div>
					)}
				</div>
			)}
		</Sheet>
	);
}

type Hold = { held: true; clashes: string[]; signatures: string[] };
const isHold = (x: unknown): x is Hold =>
	typeof x === "object" &&
	x != null &&
	(x as Hold).held === true &&
	Array.isArray((x as Hold).clashes) &&
	Array.isArray((x as Hold).signatures);
