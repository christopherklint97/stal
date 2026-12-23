// A workout beside the last time the same one was done: the best working set per exercise and
// the totals. Differences are stated, not judged: a planned light week is meant to be lighter.
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { addedKg, isBodyweightLoad } from "#/engine/settings.ts";
import { topSet } from "#/engine/stats.ts";
import { isTimedEntry, tonnageOf } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ExerciseSummary, SessionDetail } from "#/lib/api-types.ts";
import { setView } from "#/lib/set-view.ts";
import { Card } from "./ui.tsx";

type Entries = SessionDetail["entries"];

const doneSets = (entries: Entries) =>
	entries
		.flatMap((e) => e.sets)
		.filter((s) => s.setType !== "warmup" && s.completedAt != null);

export function CompareCard({
	startedAt,
	entries,
	previous,
	exercises,
}: {
	startedAt: number;
	entries: Entries;
	previous: NonNullable<SessionDetail["previous"]>;
	exercises: ReadonlyMap<string, ExerciseSummary>;
}) {
	const t = useT();
	const c = t.stats.compare;
	const both = [...entries, ...previous.entries];
	const now = doneSets(entries);
	const last = doneSets(previous.entries);
	const rows = [...new Set(both.map((e) => e.exerciseId))].flatMap((id) => {
		const exercise = exercises.get(id);
		const of = both.filter((e) => e.exerciseId === id);
		const kind = {
			timed: of.some((e) => isTimedEntry(e.sets, exercise, e)),
			bodyweight: isBodyweightLoad(exercise),
		};
		const best = (sets: typeof now) =>
			topSet(
				sets.filter((s) => s.exerciseId === id),
				kind,
			);
		const a = best(last);
		const b = best(now);
		if (!a && !b) return [];
		const show = (s: typeof a) =>
			s ? setView(s, kind.timed, t, kind.bodyweight).value : c.notDone;
		const signed = (n: number, template: string) =>
			n === 0
				? null
				: format(template, {
						n: `${n > 0 ? "+" : "−"}${fmt.kg(Math.abs(n))}`,
					});
		const load = (s: NonNullable<typeof a>) =>
			(kind.bodyweight ? addedKg(s.weightKg) : s.weightKg) ?? 0;
		const diff =
			a && b
				? (kind.timed
						? [signed((b.seconds ?? 0) - (a.seconds ?? 0), "{n} s")]
						: [
								signed(load(b) - load(a), c.kgDiff),
								signed((b.reps ?? 0) - (a.reps ?? 0), c.repsDiff),
							]
					)
						.filter(Boolean)
						.join(", ") || c.same
				: null;
		return [{ id, name: of[0].name, last: show(a), now: show(b), diff }];
	});
	if (rows.length === 0) return null;
	const then = new Date(previous.session.startedAt).getFullYear();
	const thisYear = [startedAt, Date.now()].every(
		(at) => new Date(at).getFullYear() === then,
	);
	const kg = (sets: typeof now) =>
		`${fmt.int(tonnageOf(sets, (s) => exercises.get(s.exerciseId)))} kg`;
	const cell = "whitespace-nowrap py-2 pl-3 text-right align-top";
	return (
		<Card>
			<h2 className="font-semibold">{c.title}</h2>
			<p className="mt-0.5 text-muted-foreground text-xs">
				{format(c.help, {
					date: fmt.date(previous.session.startedAt, {
						day: "numeric",
						month: "long",
						...(thisYear ? {} : { year: "numeric" }),
					}),
				})}{" "}
				{previous.light && c.light}
			</p>
			<table className="tabular mt-2 w-full text-sm">
				<thead className="text-muted-foreground text-xs">
					<tr>
						<th className="py-1 text-left font-normal">{c.exercise}</th>
						<th className="py-1 pl-3 text-right font-normal">{c.last}</th>
						<th className="py-1 pl-3 text-right font-normal">{c.now}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={r.id} className="border-t">
							<th scope="row" className="py-2 text-left align-top font-medium">
								{r.name}
							</th>
							<td className={`${cell} text-muted-foreground`}>{r.last}</td>
							<td className={cell}>
								<span className="font-semibold">{r.now}</span>
								{r.diff && (
									<span className="block text-muted-foreground text-xs">
										{r.diff}
									</span>
								)}
							</td>
						</tr>
					))}
					{(
						[
							[c.total, String(last.length), String(now.length)],
							[c.volume, kg(last), kg(now)],
						] as const
					).map(([label, a, b]) => (
						<tr key={label} className="border-t">
							<th scope="row" className="py-2 text-left font-normal">
								{label}
							</th>
							<td className={`${cell} text-muted-foreground`}>{a}</td>
							<td className={`${cell} font-semibold`}>{b}</td>
						</tr>
					))}
				</tbody>
			</table>
			<Link
				to="/history/$id"
				params={{ id: previous.session.id }}
				className="-mb-2 flex min-h-11 items-center justify-between border-t font-semibold text-primary-ink text-sm"
			>
				{c.open}
				<ChevronRight className="size-4" aria-hidden />
			</Link>
		</Card>
	);
}
