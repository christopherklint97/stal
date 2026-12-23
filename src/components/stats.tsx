// Shared pieces of the Statistics page (src/routes/history.stats.tsx) and the exercise charts:
// the Workouts | Statistics tabs, the period choice, day texts and the calendar heat map.
import { Link } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { DAY_MS, dayOf, weekOf } from "#/engine/run/days.ts";
import { type LiftChange, PERIODS, type Period } from "#/engine/stats.ts";
import { fmt, format, type Messages, useT } from "#/i18n/index.ts";
import type { StatsDay, StatsDto, StatsKind } from "#/lib/api-types.ts";
import { cn } from "#/lib/utils.ts";
import { DataTable, type HeatDay, HeatMap, heatFill } from "./charts.tsx";
import { Card, Segmented } from "./ui.tsx";

export const isPeriod = (v: unknown): v is Period =>
	(PERIODS as readonly unknown[]).includes(v);

/** A calendar day (day number) in the reader's language. */
export const dayText = (
	day: number,
	o: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" },
) => fmt.date(day * DAY_MS, { ...o, timeZone: "UTC" });

/** A day in a chart of this span: with its year once the span is longer than one. */
export const axisDay = (day: number, spanDays: number) =>
	dayText(
		day,
		spanDays > 370
			? { month: "short", year: "2-digit" }
			: { day: "numeric", month: "short" },
	);

/** "30 Nov – 23 Dec", with years when they aren't both this one. */
export function rangeText(from: number, to: number, template: string): string {
	const year = (d: number) => new Date(d * DAY_MS).getUTCFullYear();
	const plain =
		year(from) === year(to) && year(to) === new Date().getFullYear();
	const o: Intl.DateTimeFormatOptions = {
		day: "numeric",
		month: "short",
		...(plain ? {} : { year: "numeric" }),
	};
	return format(template, { from: dayText(from, o), to: dayText(to, o) });
}

/** Both history pages: the list of workouts and what they add up to. */
export function HistoryTabs() {
	const t = useT();
	const tab =
		"flex min-h-11 flex-1 items-center justify-center rounded-lg px-2 font-semibold text-sm";
	const on = { className: "bg-primary text-primary-foreground shadow-sm" };
	const off = { className: "text-muted-foreground" };
	return (
		<nav
			aria-label={t.stats.tabs.label}
			className="mx-4 mb-3 flex gap-1 rounded-xl bg-muted p-1"
		>
			<Link
				to="/history"
				activeOptions={{ exact: true }}
				className={tab}
				activeProps={on}
				inactiveProps={off}
			>
				{t.stats.tabs.workouts}
			</Link>
			<Link
				to="/history/stats"
				className={tab}
				activeProps={on}
				inactiveProps={off}
			>
				{t.stats.tabs.stats}
			</Link>
		</nav>
	);
}

export function PeriodPicker({
	value,
	onChange,
}: {
	value: Period;
	onChange: (p: Period) => void;
}) {
	const t = useT();
	return (
		<Segmented
			label={t.stats.period}
			value={value}
			options={PERIODS.map((p) => ({ value: p, label: t.stats.periods[p] }))}
			onChange={onChange}
		/>
	);
}

/** One chart with its heading and one line on what it measures. */
export function StatCard({
	id,
	title,
	help,
	children,
}: {
	id?: string;
	title: string;
	help?: ReactNode;
	children: ReactNode;
}) {
	return (
		<Card id={id} role="region" aria-label={title} className="scroll-mt-3">
			<h2 className="font-semibold">{title}</h2>
			{help && <p className="mt-0.5 text-muted-foreground text-xs">{help}</p>}
			<div className="mt-3">{children}</div>
		</Card>
	);
}

export function StatTile({
	label,
	value,
	note,
}: {
	label: string;
	value: string;
	note?: string | null;
}) {
	return (
		<div className="rounded-2xl border bg-card px-3 py-3">
			<div className="text-muted-foreground text-xs">{label}</div>
			<div className="font-bold text-lg">{value}</div>
			{note && <div className="text-muted-foreground text-xs">{note}</div>}
		</div>
	);
}

export function useKindName(): (kind: StatsKind) => string {
	const t = useT();
	return (kind) =>
		kind === "strength" || kind === "mobility" || kind === "run"
			? t.stats.health[kind]
			: t.health.activity.kinds[kind];
}

/** Working sets in a day → how dark its square is. */
const LEVEL_FROM = [1, 10, 20] as const;
const levelOf = (d: StatsDay | undefined, plain: boolean): HeatDay["level"] => {
	if (!d) return 0;
	if (plain) return 3;
	return d.sets >= LEVEL_FROM[2] ? 3 : d.sets >= LEVEL_FROM[1] ? 2 : 1;
};

// 1970-01-05 was a Monday.
const weekdayLabel = (wd: number) => dayText(4 + wd, { weekday: "narrow" });
const monthLabel = (day: number) => dayText(day, { month: "short" });

/** Every day of the period (at most a year), and what was done on the chosen one. */
export function DayMap({
	data,
	plain = false,
}: {
	data: StatsDto;
	/** Done or not, without shades or sets: the Health & energy goal. */
	plain?: boolean;
}) {
	const t = useT();
	const kindName = useKindName();
	const [picked, setPicked] = useState<number | null>(null);
	const byDay = useMemo(
		() => new Map(data.days.map((d) => [dayOf(d.date), d])),
		[data.days],
	);
	const to = dayOf(data.to);
	const from = Math.max(weekOf(dayOf(data.from)), weekOf(to) - 51 * 7);
	const days = useMemo(
		() =>
			Array.from({ length: to - from + 1 }, (_, i): HeatDay => {
				const day = from + i;
				return { day, level: levelOf(byDay.get(day), plain) };
			}),
		[byDay, from, to, plain],
	);
	const latest = data.days.at(-1);
	const day =
		picked != null && picked >= from && picked <= to
			? picked
			: latest
				? dayOf(latest.date)
				: to;
	const chosen = byDay.get(day);
	const facts = (d: StatsDay | undefined) =>
		d
			? [
					!plain && format(t.stats.consistency.sets, { n: d.sets }),
					fmt.duration(d.minutes * 60_000),
				]
					.filter(Boolean)
					.join(" · ")
			: t.stats.consistency.none;
	const what = (d: StatsDay) => [
		...d.workouts.map((w) => w.title),
		...(d.activities ?? []).map((a) => kindName(a.kind)),
	];
	// Up to a year of rows that don't change with the chosen day.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the helpers follow data and texts
	const table = useMemo(
		() => (
			<DataTable
				title={t.stats.consistency.table}
				headers={[t.history.date, t.stats.consistency.done]}
				rows={data.days.map((d) => [
					dayText(dayOf(d.date), {
						day: "numeric",
						month: "short",
						year: "numeric",
					}),
					`${what(d).join(", ")} (${facts(d)})`,
				])}
			/>
		),
		[data.days, plain, t],
	);
	const date = dayText(day, {
		weekday: "short",
		day: "numeric",
		month: "short",
		...(to - from > 300 ? { year: "numeric" } : {}),
	});
	return (
		<>
			<HeatMap
				days={days}
				selected={day - from}
				onSelect={(i) => setPicked(from + i)}
				title={t.stats.consistency.title}
				text={[date, ...(chosen ? what(chosen) : []), facts(chosen)].join(", ")}
				weekdayLabel={weekdayLabel}
				monthLabel={monthLabel}
			/>
			{!plain && (
				<ul className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
					<li>{t.stats.consistency.legend}</li>
					{([1, 2, 3] as const).map((l) => (
						<li key={l} className="flex items-center gap-1.5">
							<span
								className="inline-block size-3 rounded-sm"
								style={{ background: heatFill(l) }}
								aria-hidden
							/>
							{l === 3
								? `${LEVEL_FROM[2]}+`
								: `${LEVEL_FROM[l - 1]}–${LEVEL_FROM[l] - 1}`}
						</li>
					))}
				</ul>
			)}
			<div className="mt-2 border-t pt-2">
				<p className="text-sm" aria-hidden>
					<span className="font-semibold">{date}</span>{" "}
					<span className="text-muted-foreground">{facts(chosen)}</span>
				</p>
				{chosen?.workouts.map((w) => (
					<Link
						key={w.id}
						to="/history/$id"
						params={{ id: w.id }}
						className="flex min-h-11 items-center font-semibold text-primary-ink text-sm"
					>
						{w.title}
					</Link>
				))}
				{chosen?.activities?.map((a, i) => (
					<p
						// biome-ignore lint/suspicious/noArrayIndexKey: the same activity can be logged twice a day
						key={i}
						className="text-sm"
					>
						{kindName(a.kind)} · {fmt.duration(a.minutes * 60_000)}
					</p>
				))}
			</div>
			{table}
		</>
	);
}

/** A labelled group inside a card. */
export const SubHeading = ({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) => (
	<h3 className={cn("mt-5 font-semibold text-sm", className)}>{children}</h3>
);

/** How a lift changed, or what is missing before that can be said. */
export function changeText(
	c: LiftChange,
	t: Messages,
	amount: (by: number) => string = (by) => `${fmt.kg(by)} kg`,
): string {
	const s = t.stats.strength;
	if (c.status === "weeks") return format(s.more, { n: c.more });
	return format(c.by === 0 ? s.flat : c.by > 0 ? s.up : s.down, {
		by: amount(Math.abs(c.by)),
		n: c.weeks,
	});
}
