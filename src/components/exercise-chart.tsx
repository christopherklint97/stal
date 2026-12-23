// The exercise page's chart: one line, with the measure and the period to choose, records marked
// on it. Lifts: estimated 1RM, heaviest set, most reps at a weight, volume. Bodyweight work: reps
// and weight added. Holds and carries: the longest. The line, its change and the records come
// from the same levels as the Strength cards in Statistics (src/engine/stats.ts liftTrend).
import { LineChart as LineIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { DAY_MS, localDay } from "#/engine/run/days.ts";
import { liftTrend, type Period, periodRange } from "#/engine/stats.ts";
import { formatSeconds } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ExercisePoint } from "#/lib/api-types.ts";
import {
	firstMeasure,
	type Measure,
	measured,
	measuresOf,
	weightsOf,
} from "#/lib/exercise-measures.ts";
import { faintDotSwatch, Legend, LineChart, PointMark } from "./charts.tsx";
import { axisDay, changeText, dayText, PeriodPicker } from "./stats.tsx";
import { Card, EmptyState, Segmented } from "./ui.tsx";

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
	const measures = measuresOf(points, { timed, bodyweight });
	const [chosen, setMeasure] = useState<Measure>(() =>
		firstMeasure(points, measures),
	);
	const measure = measures.includes(chosen) ? chosen : measures[0];
	const { weights, usual } = useMemo(() => weightsOf(points), [points]);
	const [pickedKg, setKg] = useState<number | null>(null);
	const kg = pickedKg != null && weights.includes(pickedKg) ? pickedKg : usual;

	const today = localDay(
		Date.now(),
		Intl.DateTimeFormat().resolvedOptions().timeZone,
	);
	const from = (p: Period) =>
		periodRange(p, today, points[0]?.day ?? today).from;
	const [period, setPeriod] = useState<Period>(() =>
		points.filter((p) => p.day >= from("3m")).length >= RECENT_MIN
			? "3m"
			: "all",
	);
	const start = from(period);

	const weightText = (n: number) =>
		n === 0
			? bodyweight
				? x.alone
				: x.without
			: `${bodyweight ? "+" : ""}${fmt.kg(n)} kg`;
	const amount = (v: number) =>
		measure === "seconds"
			? formatSeconds(v)
			: measure === "reps"
				? format(x.reps, { n: v })
				: measure === "volumeKg"
					? `${fmt.int(v)} kg`
					: `${fmt.kg(v)} kg`;
	const text = (v: number, of: ExercisePoint | undefined) =>
		measure === "added"
			? weightText(v)
			: measure === "topKg" && of?.topReps != null
				? `${amount(v)} × ${of.topReps}`
				: amount(v);

	const all = measured(points, measure, kg);
	const { levels, change } = liftTrend(all, start);
	const span = levels.length
		? levels[levels.length - 1].day - levels[0].day
		: 0;
	const line = levels.map((l) => ({
		x: l.day * DAY_MS,
		y: l.value,
		xLabel: format(x.window, {
			date: dayText(l.day, {
				day: "numeric",
				month: "short",
				...(span > 300 ? { year: "2-digit" } : {}),
			}),
		}),
		tick: axisDay(l.day, span),
		yLabel: text(
			l.value,
			all.find((p) => p.day === l.from && p.value === l.value)?.of,
		),
		hollow: !l.counted,
		mark: l.high,
		note: l.high ? x.mark : undefined,
	}));
	const dots = levels.length
		? all
				.filter((p) => p.day >= Math.min(start, levels[0].day))
				.map((p) => ({ x: p.day * DAY_MS, y: p.value }))
		: [];
	const inPeriod = points.some((p) => p.day >= start);
	return (
		<>
			<PeriodPicker value={period} onChange={setPeriod} />
			<Card>
				{measures.length > 1 && (
					<div className="mb-4">
						<Segmented
							label={x.chart}
							value={measure}
							options={measures.map((m) => ({
								value: m,
								label: x.metrics[m],
							}))}
							onChange={setMeasure}
						/>
					</div>
				)}
				<h2 className="font-semibold">{x.titles[measure]}</h2>
				<p className="mb-2 text-muted-foreground text-xs">
					{x.help[measure]} {line.length > 0 && x.line}
				</p>
				{measure === "reps" && weights.length > 1 && (
					<label className="mb-3 flex items-center gap-3 text-sm">
						{x.weight}
						<select
							value={kg}
							onChange={(e) => setKg(Number(e.target.value))}
							className="tabular min-h-11 flex-1 rounded-xl border bg-card px-3 text-base"
						>
							{weights.map((w) => (
								<option key={w} value={w}>
									{weightText(w)}
								</option>
							))}
						</select>
					</label>
				)}
				{line.length > 0 ? (
					<>
						<LineChart
							points={line}
							dots={dots}
							steady
							title={x.titles[measure]}
							tableHeaders={[t.history.date, x.titles[measure]]}
						/>
						<p className="mt-1 text-sm">{changeText(change, t, amount)}</p>
						<Legend
							items={[
								{ key: "dot", label: x.dot, swatch: faintDotSwatch },
								...(line.some((p) => p.mark)
									? [
											{
												key: "mark",
												label: x.mark,
												swatch: <PointMark cx={7} cy={7} r={3.5} mark />,
											},
										]
									: []),
								...(line.some((p) => p.hollow)
									? [
											{
												key: "early",
												label: measure === "e1rm" ? x.earlyRated : x.early,
												swatch: <PointMark cx={7} cy={7} r={5} hollow />,
											},
										]
									: []),
							]}
						/>
					</>
				) : measure === "e1rm" && inPeriod ? (
					<EmptyState
						icon={<LineIcon className="size-8" />}
						title={x.noEstimateTitle}
						body={x.noEstimate}
					/>
				) : (
					<EmptyState
						icon={<LineIcon className="size-8" />}
						title={t.exercises.noDataTitle}
						body={
							points.length === 0
								? t.exercises.noDataBody
								: measure === "reps" && inPeriod
									? x.noneAtWeight
									: x.noneInPeriod
						}
					/>
				)}
			</Card>
		</>
	);
}
