// Statistics for the Health & energy goal: what they have done, in plain counts and minutes.
// Nothing here compares, falls short, or mentions loads, records or effort.
import { Link } from "@tanstack/react-router";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { HealthStats } from "#/lib/api-types.ts";
import { useUi } from "#/lib/hooks.ts";
import { BarList } from "./charts.tsx";
import { DayMap, StatCard, StatTile, useKindName } from "./stats.tsx";

export function HealthView({ data }: { data: HealthStats }) {
	const t = useT();
	const ui = useUi();
	const kindName = useKindName();
	const { totals } = data;
	const times = (n: number) => format(t.stats.health.times, { n });
	return (
		<>
			<section aria-label={t.stats.health.done}>
				<h2 className="mb-2 font-semibold">{t.stats.health.done}</h2>
				<div className="grid grid-cols-2 gap-2">
					<StatTile
						label={t.stats.summary.workouts}
						value={fmt.int(totals.workouts)}
					/>
					<StatTile
						label={
							ui.running
								? t.stats.health.activitiesAll
								: t.stats.health.activities
						}
						value={fmt.int(totals.activities)}
					/>
					<StatTile
						label={t.stats.health.time}
						value={fmt.duration(totals.minutes * 60_000)}
					/>
					<StatTile label={t.stats.health.days} value={fmt.int(totals.days)} />
				</div>
			</section>
			<StatCard
				id="consistency"
				title={t.stats.consistency.title}
				help={`${t.stats.consistency.helpHealth}${data.period === "all" ? ` ${t.stats.consistency.lastYear}` : ""}`}
			>
				{data.streakWeeks >= 2 && (
					<p className="mb-3 font-semibold text-sm">
						{format(t.stats.consistency.streak, { n: data.streakWeeks })}
					</p>
				)}
				<DayMap data={data} plain />
			</StatCard>
			<StatCard title={t.stats.health.kinds}>
				<BarList
					rows={data.kinds.map((k) => ({
						key: k.kind,
						label: kindName(k.kind),
						value: k.minutes,
						valueLabel: `${times(k.count)} · ${fmt.duration(k.minutes * 60_000)}`,
					}))}
				/>
			</StatCard>
			{data.exercises.length > 0 && (
				<StatCard title={t.stats.health.exercises}>
					<ul className="divide-y">
						{data.exercises.map((e) => (
							<li key={e.exerciseId}>
								<Link
									to="/exercises/$id"
									params={{ id: e.exerciseId }}
									className="flex min-h-11 items-center justify-between gap-3 text-sm"
								>
									<span className="min-w-0 truncate font-semibold text-primary-ink">
										{e.name}
									</span>
									<span className="shrink-0 text-muted-foreground">
										{times(e.workouts)}
									</span>
								</Link>
							</li>
						))}
					</ul>
				</StatCard>
			)}
		</>
	);
}
