// The exercise page's chart: one line, with the measure and the period to choose, records marked
// on it. Lifts: estimated 1RM, heaviest set, volume, most reps. Bodyweight work: reps and weight
// added. Holds and carries: the longest.
import { LineChart as LineIcon } from "lucide-react";
import { useState } from "react";
import { DAY_MS, localDay } from "#/engine/run/days.ts";
import {
	highestSoFar,
	liftChange,
	type Period,
	periodRange,
	weekBests,
} from "#/engine/stats.ts";
import { formatSeconds } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ExercisePoint } from "#/lib/api-types.ts";
import { Legend, LineChart, PointMark } from "./charts.tsx";
import { changeText, PeriodPicker } from "./stats.tsx";
import { Card, EmptyState, Segmented } from "./ui.tsx";

type Metric = "e1rm" | "topKg" | "added" | "volumeKg" | "maxReps" | "seconds";

const metricOf = (p: ExercisePoint, m: Metric): number | null =>
	m === "added" ? p.topKg : p[m];

/** A line of more points than this shows the best of each week. */
const MAX_POINTS = 150;
/** Fewer workouts than this in the last three months: start with everything. */
const RECENT_MIN = 4;

export function ExerciseChart({
	points,
	timed,
	bodyweight,
}: {
	/** Every finished workout with the exercise, oldest first. */
	points: readonly ExercisePoint[];
	timed: boolean;
	bodyweight: boolean;
}) {
	const t = useT();
	const x = t.stats.exercise;
	const metrics: Metric[] = timed
		? ["seconds"]
		: bodyweight
			? points.some((p) => p.topKg)
				? ["maxReps", "added"]
				: ["maxReps"]
			: ["e1rm", "topKg", "volumeKg", "maxReps"];
	const [chosen, setMetric] = useState<Metric>(metrics[0]);
	const metric = metrics.includes(chosen) ? chosen : metrics[0];
	const dayOf = (ms: number) =>
		localDay(ms, Intl.DateTimeFormat().resolvedOptions().timeZone);
	const from = (p: Period) =>
		periodRange(p, dayOf(Date.now()), dayOf(points[0]?.at ?? Date.now())).from;
	const within = <P extends { at: number }>(list: readonly P[], p: Period) =>
		list.filter((q) => dayOf(q.at) >= from(p));
	const [period, setPeriod] = useState<Period>(() =>
		within(points, "3m").length >= RECENT_MIN ? "3m" : "all",
	);

	const text = (v: number) =>
		metric === "seconds"
			? formatSeconds(v)
			: metric === "maxReps"
				? format(x.reps, { n: v })
				: metric === "volumeKg"
					? `${fmt.int(v)} kg`
					: metric === "added"
						? `+${fmt.kg(v)} kg`
						: `${fmt.kg(Math.round(v * 10) / 10)} kg`;
	const known = points.flatMap((p) => {
		const value = metricOf(p, metric);
		// A volume of 0 is a workout without weights, not a low point.
		return value == null || (metric === "volumeKg" && value === 0)
			? []
			: [{ at: p.at, value, light: p.light }];
	});
	// Judged over all workouts, so a shorter period doesn't invent records.
	const highest = highestSoFar(known.map((p) => p.value));
	const shown = within(
		known.map((p, i) => ({ ...p, mark: highest[i] })),
		period,
	);
	const drawn = weekBests(shown, (p) => p.value, MAX_POINTS);
	const years =
		drawn.length > 1 && drawn[drawn.length - 1].at - drawn[0].at > 370 * DAY_MS;
	const line = drawn.map((p) => ({
		x: p.at,
		y: p.value,
		xLabel: fmt.date(p.at, {
			day: "numeric",
			month: "short",
			...(years ? { year: "2-digit" } : {}),
		}),
		yLabel: text(p.value),
		hollow: p.light,
		mark: p.mark,
		note:
			[p.mark && x.mark, p.light && x.light].filter(Boolean).join(" · ") ||
			undefined,
	}));
	return (
		<>
			<PeriodPicker value={period} onChange={setPeriod} />
			<Card>
				{metrics.length > 1 && (
					<div className="mb-4">
						<Segmented
							label={x.chart}
							value={metric}
							options={metrics.map((m) => ({ value: m, label: x.metrics[m] }))}
							onChange={setMetric}
						/>
					</div>
				)}
				<h2 className="font-semibold">{x.titles[metric]}</h2>
				<p className="mb-2 text-muted-foreground text-xs">
					{x.help[metric]} {drawn.length < shown.length && x.weekly}
				</p>
				{line.length > 0 ? (
					<>
						<LineChart
							points={line}
							title={x.titles[metric]}
							tableHeaders={[t.history.date, x.titles[metric]]}
						/>
						{metric === "e1rm" && (
							<p className="mt-1 text-sm">
								{changeText(
									liftChange(
										shown.map((p) => ({
											at: p.at,
											e1rm: p.value,
											light: p.light,
										})),
									),
									t,
								)}
							</p>
						)}
						<Legend
							items={[
								...(line.some((p) => p.mark)
									? [
											{
												key: "mark",
												label: x.mark,
												swatch: <PointMark cx={7} cy={7} r={3.5} mark />,
											},
										]
									: []),
								...(line.length <= 40 && line.some((p) => p.hollow)
									? [
											{
												key: "light",
												label: x.light,
												swatch: <PointMark cx={7} cy={7} r={5} hollow />,
											},
										]
									: []),
							]}
						/>
					</>
				) : (
					<EmptyState
						icon={<LineIcon className="size-8" />}
						title={t.exercises.noDataTitle}
						body={points.length > 0 ? x.noneInPeriod : t.exercises.noDataBody}
					/>
				)}
			</Card>
		</>
	);
}
