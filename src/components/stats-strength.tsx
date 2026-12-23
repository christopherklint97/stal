// Statistics for the strength goal: insights, totals, consistency, strength, muscles, load and
// records of one period. The numbers and every rule behind them come from the server
// (src/server/stats.ts, src/engine/stats.ts); this only draws them.
import { Link } from "@tanstack/react-router";
import { ArrowDown, ChevronDown, ChevronRight, Trophy } from "lucide-react";
import { useMemo, useState } from "react";
import type { Group } from "#/engine/comeback.ts";
import { dayOf } from "#/engine/run/days.ts";
import { isBodyweightLoad } from "#/engine/settings.ts";
import {
	type Insight,
	spanSize,
	type WeekSpan,
	weekSpans,
} from "#/engine/stats.ts";
import { type HeatLevel, heatLevel } from "#/engine/volume.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { StatsRecord, StrengthStats } from "#/lib/api-types.ts";
import { useExerciseMap } from "#/lib/hooks.ts";
import { setView } from "#/lib/set-view.ts";
import {
	BarList,
	barSwatch,
	heatFill,
	Legend,
	PointMark,
	Sparkline,
	targetSwatch,
	type WeekBar,
	WeekChart,
} from "./charts.tsx";
import {
	axisDay,
	changeText,
	DayMap,
	rangeText,
	StatCard,
	StatTile,
	SubHeading,
} from "./stats.tsx";
import { Button, Segmented } from "./ui.tsx";

/** A bar per week for a year (and the week of today's date a year ago); then averages. */
const MAX_BARS = 53;
/** Columns that leave a muscle's squares big enough to read on a phone. */
const MAX_COLUMNS = 13;

/** Sets as the volume rules count them: halves for helping muscles. */
const half = (n: number) => fmt.kg(Math.round(n * 2) / 2);
const oneDecimal = (n: number) => fmt.kg(Math.round(n * 10) / 10);

const SECTION: Record<Insight["kind"], string> = {
	lift_up: "strength",
	under_target: "muscles",
	plan_met: "consistency",
	streak: "consistency",
};

export function StrengthView({ data }: { data: StrengthStats }) {
	const [muscle, setMuscle] = useState<Group | null>(null);
	return (
		<>
			<Insights
				list={data.insights}
				onShow={(i) => {
					if (i.kind === "under_target") setMuscle(i.group);
					document.getElementById(SECTION[i.kind])?.scrollIntoView();
				}}
			/>
			<Summary data={data} />
			<Consistency data={data} />
			<Strength lifts={data.lifts} />
			<Muscles data={data} open={muscle} onOpen={setMuscle} />
			<Load data={data} />
			<Records data={data} />
		</>
	);
}

function Insights({
	list,
	onShow,
}: {
	list: readonly Insight[];
	onShow: (i: Insight) => void;
}) {
	const t = useT();
	const s = t.stats.insights;
	if (list.length === 0) return null;
	const text = (i: Insight) =>
		i.kind === "lift_up"
			? format(s.liftUp, { name: i.name, kg: fmt.kg(i.kg), n: i.weeks })
			: i.kind === "under_target"
				? format(i.atLeast ? s.underTargetAtLeast : s.underTarget, {
						group: t.group[i.group],
						n: i.weeks,
					})
				: format(i.kind === "plan_met" ? s.planMet : s.streak, { n: i.weeks });
	return (
		<StatCard title={s.title}>
			<ul className="-my-2 divide-y">
				{list.map((i) => (
					<li key={text(i)}>
						<button
							type="button"
							className="flex min-h-12 w-full items-center gap-3 py-2 text-left text-sm"
							onClick={() => onShow(i)}
						>
							<span className="flex-1">{text(i)}</span>
							<ArrowDown
								className="size-4 shrink-0 text-muted-foreground"
								aria-label={s.show}
							/>
						</button>
					</li>
				))}
			</ul>
		</StatCard>
	);
}

function Summary({ data }: { data: StrengthStats }) {
	const t = useT();
	const s = t.stats.summary;
	const { now, before, lightWeeks } = data.summary;
	const time = (m: number) => fmt.duration(m * 60_000);
	const kg = (n: number) => `${fmt.int(n)} kg`;
	const tiles = [
		{ label: s.workouts, of: "workouts", show: fmt.int },
		{ label: s.sets, of: "sets", show: fmt.int },
		{ label: s.kg, of: "kg", show: kg },
		{ label: s.time, of: "minutes", show: time },
		{ label: s.records, of: "records", show: fmt.int },
	] as const;
	const note = (of: (typeof tiles)[number]) => {
		if (!before) return null;
		// Rounded first, so the difference is the one between the two numbers shown.
		const [a, b] = [Math.round(now[of.of]), Math.round(before[of.of])];
		if (a === b) return s.same;
		return format(s.before, {
			diff: `${a > b ? "+" : "−"}${of.show(Math.abs(a - b))}`,
			value: of.show(b),
		});
	};
	return (
		<section aria-label={s.title}>
			<h2 className="mb-2 font-semibold">{s.title}</h2>
			<div className="grid grid-cols-2 gap-2">
				{tiles.map((x) => (
					<StatTile
						key={x.of}
						label={x.label}
						value={x.show(now[x.of])}
						note={note(x)}
					/>
				))}
				<StatTile label={s.streak} value={fmt.int(data.streakWeeks)} />
			</div>
			<p className="mt-2 text-muted-foreground text-xs">
				{before
					? `${rangeText(dayOf(before.from), dayOf(before.to), s.compared)} `
					: data.period !== "all" && `${s.none} `}
				{before &&
					lightWeeks.now !== lightWeeks.before &&
					`${format(s.light, lightWeeks)} `}
				{s.kgHelp}
			</p>
		</section>
	);
}

/** The period's weeks as bars: one each, or averages of several once they no longer fit. */
function useSpans(data: StrengthStats, max: number) {
	const thisWeek = dayOf(data.thisWeek);
	const size = spanSize(data.weeks.length, max);
	const spans = useMemo(
		() =>
			weekSpans(
				data.weeks.map((w) => ({
					...w,
					// A bar of its own shows the whole week's plan, also for the week going on.
					planned: size === 1 ? w.plannedWeek : w.planned,
				})),
				thisWeek,
				size,
			),
		[data.weeks, thisWeek, size],
	);
	return { spans, size, thisWeek };
}

function useWeekBars() {
	const t = useT();
	const w = t.stats.week;
	return (
		spans: readonly WeekSpan[],
		of: (s: WeekSpan) => {
			value: number;
			valueLabel: string;
			target?: number | null;
		},
	): WeekBar[] => {
		const length = spans.length
			? spans[spans.length - 1].to - spans[0].from
			: 0;
		return spans.map((s) => ({
			key: s.from,
			tick: axisDay(s.from, length),
			label: rangeText(s.from, s.to + 6, w.of),
			light: s.light != null,
			open: s.open,
			note:
				[
					s.weeks > 1 && w.average.toLowerCase(),
					s.open && w.unfinished,
					s.light &&
						(s.weeks > 1
							? w.light
							: s.light === "deload"
								? w.deload
								: w.rampIn
						).toLowerCase(),
				]
					.filter(Boolean)
					.join(", ") || undefined,
			...of(s),
		}));
	};
}

/** Only the kinds of bar that are there. */
function WeekLegend({ bars, target }: { bars: WeekBar[]; target?: string }) {
	const t = useT();
	const w = t.stats.week;
	const light = bars.some((b) => b.light);
	const open = bars.find((b) => b.open);
	const withTarget = target != null && bars.some((b) => b.target);
	return (
		<Legend
			items={[
				...(light && bars.some((b) => !b.light && !b.open)
					? [{ key: "ordinary", label: w.ordinary, swatch: barSwatch({}) }]
					: []),
				...(light
					? [
							{
								key: "light",
								label: w.light,
								swatch: barSwatch({ light: true }),
							},
						]
					: []),
				...(open
					? [{ key: "open", label: w.open, swatch: barSwatch(open) }]
					: []),
				...(withTarget
					? [{ key: "target", label: target, swatch: targetSwatch }]
					: []),
			]}
		/>
	);
}

/** Said once under a chart whose bars are averages. */
const useAverageNote = () => {
	const t = useT();
	return (size: number) =>
		size > 1 ? format(t.stats.week.averages, { n: size }) : null;
};

function Consistency({ data }: { data: StrengthStats }) {
	const t = useT();
	const c = t.stats.consistency;
	const { spans, size } = useSpans(data, MAX_BARS);
	const averageNote = useAverageNote();
	const bars = useWeekBars()(spans, (s) => {
		const other = oneDecimal(s.workouts - s.done);
		return {
			value: s.done,
			valueLabel:
				s.planned == null
					? format(c.doneOnly, { done: oneDecimal(s.done) })
					: format(c.doneOf, {
							done: oneDecimal(s.done),
							planned: oneDecimal(s.planned),
						}) + (other === "0" ? "" : format(c.other, { n: other })),
			target: s.planned,
		};
	});
	return (
		<StatCard
			id="consistency"
			title={c.title}
			help={data.weeks.length > 52 ? `${c.help} ${c.lastYear}` : c.help}
		>
			<DayMap data={data} />
			<SubHeading>{c.planned}</SubHeading>
			<p className="mb-3 text-muted-foreground text-xs">
				{c.plannedHelp} {averageNote(size)}
			</p>
			<WeekChart
				bars={bars}
				title={c.planned}
				headers={[t.stats.week.header, c.done, c.plan]}
				axis={oneDecimal}
				legend={<WeekLegend bars={bars} target={c.plan} />}
			/>
		</StatCard>
	);
}

function Strength({ lifts }: { lifts: StrengthStats["lifts"] }) {
	const t = useT();
	const s = t.stats.strength;
	return (
		<StatCard id="strength" title={s.title} help={s.help}>
			{lifts.length === 0 && (
				<p className="text-muted-foreground text-sm">{s.none}</p>
			)}
			<ul className="grid grid-cols-2 gap-2">
				{lifts.map((l) => (
					<li key={l.exerciseId}>
						<Link
							to="/exercises/$id"
							params={{ id: l.exerciseId }}
							className="flex h-full flex-col rounded-xl border p-3"
						>
							<span className="line-clamp-2 font-semibold text-sm">
								{l.name}
							</span>
							<span className="mt-auto pt-1">
								<span className="font-bold text-lg">
									{fmt.kg(l.levels.at(-1)?.value)} kg
								</span>
							</span>
							<Sparkline
								points={l.levels.map((p) => ({
									x: p.day,
									y: p.value,
									hollow: !p.counted,
								}))}
							/>
							<span className="text-muted-foreground text-xs">
								{changeText(l.change, t)}
							</span>
						</Link>
					</li>
				))}
			</ul>
			{lifts.some((l) => l.levels.some((p) => !p.counted)) && (
				<Legend
					items={[
						{
							key: "early",
							label: s.early,
							swatch: <PointMark cx={7} cy={7} r={5} hollow />,
						},
					]}
				/>
			)}
		</StatCard>
	);
}

const HEAT_STEP: Record<HeatLevel, 0 | 1 | 2 | 3> = {
	none: 0,
	low: 1,
	building: 2,
	target: 3,
	high: 3,
};
const LEVELS: readonly Level[] = [
	"none",
	"untargeted",
	"low",
	"building",
	"target",
	"high",
];

/** A muscle's level in a week; trained without a target to hold it against is its own. */
type Level = HeatLevel | "untargeted";
const levelIn = (s: WeekSpan, g: Group): Level => {
	const done = s.groups[g] ?? 0;
	const target = s.targets[g] ?? 0;
	return target <= 0 && done > 0 ? "untargeted" : heatLevel(done, target);
};

/** A week's square: the darker the closer to the target; a bar on top when above it. */
function LevelSquare({ level, open }: { level: Level; open?: boolean }) {
	return (
		<span
			className="flex h-6 min-w-0 flex-1 items-start justify-center rounded-sm"
			style={
				open
					? {
							boxShadow: `inset 0 0 0 1.5px ${level === "none" ? "var(--border)" : "var(--chart-line)"}`,
						}
					: {
							background:
								level === "untargeted"
									? "color-mix(in oklab, var(--muted-foreground) 50%, var(--card))"
									: heatFill(HEAT_STEP[level]),
						}
			}
		>
			{level === "high" && !open && (
				<span
					className="mt-1 h-0.5 w-1/2 rounded-full"
					style={{ background: "var(--chart-on)" }}
				/>
			)}
		</span>
	);
}

function Muscles({
	data,
	open,
	onOpen,
}: {
	data: StrengthStats;
	open: Group | null;
	onOpen: (g: Group | null) => void;
}) {
	const t = useT();
	const m = t.stats.muscles;
	const { spans, size, thisWeek } = useSpans(data, MAX_COLUMNS);
	const averageNote = useAverageNote();
	// Muscles trained or with a target in the period, in the app's usual order.
	const groups = (Object.keys(t.group) as Group[]).filter((g) =>
		data.weeks.some((w) => (w.groups[g] ?? 0) > 0 || (w.targets?.[g] ?? 0) > 0),
	);
	const length = spans.length ? spans[spans.length - 1].to - spans[0].from : 0;
	const finished = data.weeks.filter((w) => dayOf(w.start) < thisWeek);
	const average = (g: Group) =>
		finished.length === 0
			? "–"
			: oneDecimal(
					finished.reduce((n, w) => n + (w.groups[g] ?? 0), 0) /
						finished.length,
				);
	return (
		<StatCard
			id="muscles"
			title={m.title}
			help={[m.help, averageNote(size)].filter(Boolean).join(" ")}
		>
			{groups.length === 0 ? (
				<p className="text-muted-foreground text-sm">{m.none}</p>
			) : (
				<>
					<div className="flex items-end gap-2 text-[10px] text-muted-foreground">
						<span className="w-20 shrink-0" />
						<span className="flex flex-1 justify-between">
							<span>{axisDay(spans[0]?.from ?? thisWeek, length)}</span>
							{spans.length > 2 && (
								<span>{axisDay(spans[spans.length - 1].from, length)}</span>
							)}
						</span>
						<span className="w-14 shrink-0 text-right leading-tight">
							{m.average}
						</span>
					</div>
					<ul>
						{groups.map((g) => (
							<li key={g} className="border-b last:border-b-0">
								<button
									type="button"
									aria-expanded={open === g}
									onClick={() => onOpen(open === g ? null : g)}
									className="flex min-h-11 w-full items-center gap-2 text-left"
								>
									<span className="w-20 shrink-0 truncate font-medium text-sm">
										{t.group[g]}
									</span>
									<span className="flex flex-1 gap-0.5" aria-hidden>
										{spans.map((s) => (
											<LevelSquare
												key={s.from}
												level={levelIn(s, g)}
												open={s.open}
											/>
										))}
									</span>
									<span className="tabular flex w-14 shrink-0 items-center justify-end gap-1 text-sm">
										{average(g)}
										<span className="sr-only">{m.average}</span>
										<ChevronDown
											className={
												open === g
													? "size-4 rotate-180 text-muted-foreground"
													: "size-4 text-muted-foreground"
											}
											aria-hidden
										/>
									</span>
								</button>
								{open === g && <MuscleDetail data={data} group={g} />}
							</li>
						))}
					</ul>
					<ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground text-xs">
						{LEVELS.filter((l) =>
							groups.some((g) =>
								spans.some((s) => !s.open && levelIn(s, g) === l),
							),
						).map((l) => (
							<li key={l} className="flex items-center gap-1.5">
								<span className="flex w-4" aria-hidden>
									<LevelSquare level={l} />
								</span>
								{l === "untargeted" ? m.untargeted : t.volume.levels[l]}
							</li>
						))}
						{spans.some((s) => s.open) && (
							<li className="flex items-center gap-1.5">
								<span className="flex w-4" aria-hidden>
									<LevelSquare level="low" open />
								</span>
								{t.stats.week.open}
							</li>
						)}
					</ul>
				</>
			)}
			{data.balance && <Balance balance={data.balance} />}
		</StatCard>
	);
}

function MuscleDetail({ data, group }: { data: StrengthStats; group: Group }) {
	const t = useT();
	const m = t.stats.muscles;
	const { spans, size } = useSpans(data, MAX_BARS);
	const averageNote = useAverageNote();
	const bars = useWeekBars()(spans, (s) => {
		const value = s.groups[group] ?? 0;
		const target = s.targets[group] ?? 0;
		return {
			value,
			valueLabel:
				target > 0
					? format(m.ofTarget, { n: half(value), target: half(target) })
					: format(m.sets, { n: half(value) }),
			target: target > 0 ? target : null,
		};
	});
	const behind = data.muscles.find((x) => x.group === group);
	const title = format(m.detail, { group: t.group[group] });
	return (
		<div className="pb-4">
			<WeekChart
				bars={bars}
				title={title}
				headers={[t.stats.week.header, title, m.target]}
				axis={half}
				legend={<WeekLegend bars={bars} target={m.target} />}
			/>
			<p className="mt-2 text-muted-foreground text-xs">
				{averageNote(size)}{" "}
				{behind &&
					data.weeks.some((w) => w.targets?.[group]) &&
					format(m.range, {
						group: t.group[group].toLowerCase(),
						low: behind.range[0],
						high: behind.range[1],
					})}
			</p>
			{behind && (
				<>
					<SubHeading className="mt-3">{m.behind}</SubHeading>
					<p className="text-muted-foreground text-xs">{m.behindHelp}</p>
					<BarList
						rows={behind.exercises.map((e) => ({
							key: e.exerciseId,
							label: (
								<Link
									to="/exercises/$id"
									params={{ id: e.exerciseId }}
									className="flex min-h-9 items-end pt-2 font-semibold text-primary-ink"
								>
									{e.name}
								</Link>
							),
							value: e.sets,
							valueLabel: format(m.sets, { n: half(e.sets) }),
						}))}
					/>
				</>
			)}
		</div>
	);
}

function Balance({
	balance,
}: {
	balance: NonNullable<StrengthStats["balance"]>;
}) {
	const t = useT();
	const m = t.stats.muscles;
	const row = (key: keyof typeof balance) => ({
		key,
		label: m[key],
		value: balance[key],
		valueLabel: format(m.sets, { n: fmt.int(balance[key]) }),
	});
	return (
		<>
			<SubHeading>{m.balance}</SubHeading>
			<p className="mb-2 text-muted-foreground text-xs">{m.balanceHelp}</p>
			<BarList rows={[row("upper"), row("lower")]} />
			<div className="mt-3 border-t pt-2">
				<BarList rows={[row("push"), row("pull")]} />
			</div>
		</>
	);
}

function Load({ data }: { data: StrengthStats }) {
	const t = useT();
	const l = t.stats.load;
	const [measure, setMeasure] = useState<"kg" | "sets">("kg");
	const { spans, size } = useSpans(data, MAX_BARS);
	const averageNote = useAverageNote();
	const bars = useWeekBars()(spans, (s) => ({
		value: s[measure],
		valueLabel:
			measure === "kg"
				? format(l.kgValue, { n: fmt.int(s.kg) })
				: format(l.setsValue, { n: fmt.int(s.sets) }),
	}));
	return (
		<StatCard
			id="load"
			title={l.title}
			help={[l.help, averageNote(size)].filter(Boolean).join(" ")}
		>
			<div className="mb-3">
				<Segmented
					label={l.measure}
					value={measure}
					options={[
						{ value: "kg", label: l.kg },
						{ value: "sets", label: l.sets },
					]}
					onChange={setMeasure}
				/>
			</div>
			<WeekChart
				bars={bars}
				title={l.title}
				headers={[t.stats.week.header, measure === "kg" ? l.kg : l.sets]}
				axis={fmt.int}
				legend={<WeekLegend bars={bars} />}
			/>
		</StatCard>
	);
}

/** Records listed before "Show all". */
const RECORDS_SHOWN = 5;

function Records({ data }: { data: StrengthStats }) {
	const t = useT();
	const r = t.stats.records;
	const [all, setAll] = useState(false);
	const list = all ? data.records : data.records.slice(0, RECORDS_SHOWN);
	return (
		<StatCard id="records" title={r.title} help={r.help}>
			{list.length === 0 && (
				<p className="text-muted-foreground text-sm">{r.none}</p>
			)}
			<ol>
				{list.map((x) => (
					<RecordRow key={x.setId} record={x} />
				))}
			</ol>
			{!all && data.records.length > RECORDS_SHOWN && (
				<Button className="mt-2 w-full" onClick={() => setAll(true)}>
					{format(r.all, { n: data.records.length })}
				</Button>
			)}
			{all && data.summary.now.records > data.records.length && (
				<p className="mt-2 text-muted-foreground text-xs">
					{format(r.latest, {
						n: data.records.length,
						total: data.summary.now.records,
					})}
				</p>
			)}
		</StatCard>
	);
}

function RecordRow({ record }: { record: StatsRecord }) {
	const t = useT();
	const r = t.stats.records;
	const exercises = useExerciseMap();
	const [first, ...rest] = record.kinds;
	if (!first) return null;
	const value = fmt.kg(Math.round(first.value * 10) / 10);
	const headline =
		first.kind === "e1rm"
			? format(r.e1rm, { value })
			: first.kind === "weight"
				? format(r.weight, { value: fmt.kg(first.value) })
				: first.kind === "reps"
					? format(r.reps, { reps: first.reps ?? 0 })
					: format(r.volume, { value: fmt.int(first.value) });
	const set = setView(
		record,
		false,
		t,
		isBodyweightLoad(exercises.get(record.exerciseId)),
	).value;
	return (
		<li className="border-b last:border-b-0">
			<Link
				to="/history/$id"
				params={{ id: record.sessionId }}
				className="flex min-h-11 items-center gap-3 py-2 text-sm"
			>
				<Trophy className="size-4 shrink-0 text-primary-ink" aria-hidden />
				<span className="min-w-0 flex-1">
					<span className="flex items-baseline justify-between gap-2">
						<span className="truncate font-semibold">{record.name}</span>
						<span className="shrink-0 text-muted-foreground text-xs">
							{fmt.date(record.at, {
								day: "numeric",
								month: "short",
								...(new Date(record.at).getFullYear() ===
								new Date().getFullYear()
									? {}
									: { year: "numeric" }),
							})}
						</span>
					</span>
					<span className="tabular block">{set}</span>
					<span className="block text-muted-foreground text-xs">
						{headline}
						{first.previous != null &&
							`, ${format(r.was, { value: fmt.kg(Math.round(first.previous * 10) / 10) })}`}
						{rest.length > 0 && ` · ${format(r.more, { n: rest.length })}`}
					</span>
				</span>
				<ChevronRight
					className="size-4 shrink-0 text-muted-foreground"
					aria-hidden
				/>
			</Link>
		</li>
	);
}
