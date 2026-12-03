// "How your plan adapts": where each number comes from (the rules engine or the AI coach), what
// the engine decided after the last workout and when each layer runs next. These components only
// show the server's and the engine's output; nothing here decides anything.
import { Link } from "@tanstack/react-router";
import { ArrowRight, ChevronRight } from "lucide-react";
import { reasonText } from "#/engine/progression.ts";
import { fmt, format, getLocale, type Messages, useT } from "#/i18n/index.ts";
import { intlLocale } from "#/i18n/locale.ts";
import { changedCount, deloadText, healthLastAt } from "#/lib/adapt-text.ts";
import type {
	AdaptDto,
	Bootstrap,
	EngineDecisionDto,
	ExerciseDecision,
} from "#/lib/api-types.ts";
import { useApp } from "#/lib/app-store.ts";
import { useFetch } from "#/lib/hooks.ts";
import { itemTitle } from "./health.tsx";
import { liftWeekOf } from "./lift-week.tsx";
import { dayLabel } from "./run.tsx";
import { SourceInfo, SourceTag } from "./source.tsx";
import { Card } from "./ui.tsx";

// --- formatting ---------------------------------------------------------------------------

/** "Tue 1 Dec, 18:04" in the UI language (optionally in a given time zone). */
export function when(ms: number, tz?: string): string {
	const o: Intl.DateTimeFormatOptions = {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
	};
	try {
		return new Intl.DateTimeFormat(intlLocale(getLocale()), {
			...o,
			timeZone: tz,
		}).format(ms);
	} catch {
		return new Intl.DateTimeFormat(intlLocale(getLocale()), o).format(ms);
	}
}

const load = (t: Messages, kg: number | null, reps: number | null) =>
	kg != null
		? `${fmt.kg(kg)} kg × ${reps ?? "–"}`
		: format(t.adapt.rules.reps, { n: reps ?? "–" });

/** The next lifting workout's weekday from the programme, if there is one. */
function nextWorkoutText(t: Messages, boot: Bootstrap | null, now: number) {
	const next = boot?.programme ? liftWeekOf(boot.programme, now).next : null;
	return next
		? format(t.adapt.rules.next, {
				day: dayLabel(next.day, { weekday: "short" }),
			})
		: t.adapt.rules.nextAny;
}

// --- the decision -------------------------------------------------------------------------

function ExerciseRow({ e, name }: { e: ExerciseDecision; name: string }) {
	const t = useT();
	return (
		<li className="py-2.5">
			<span className="block font-medium">{name}</span>
			<span className="mt-0.5 flex flex-wrap items-center gap-x-2 tabular text-sm">
				<span className="text-muted-foreground">
					{load(t, e.did.kg, e.did.reps)}
				</span>
				<ArrowRight
					className="size-4 text-muted-foreground"
					aria-label={t.draft.to}
				/>
				<span className="font-semibold">{load(t, e.next.kg, e.next.reps)}</span>
				<span className="text-muted-foreground">
					· {format(t.adapt.rules.sets, { n: e.next.sets })}
				</span>
			</span>
			<span className="mt-0.5 block text-muted-foreground text-xs">
				{reasonText(e.next.reason)}
			</span>
		</li>
	);
}

export function DecisionList({ d }: { d: EngineDecisionDto }) {
	return (
		<ul className="divide-y">
			{d.exercises.map((e) => (
				<ExerciseRow
					key={e.exerciseId}
					e={e}
					name={d.names[e.exerciseId] ?? e.exerciseId}
				/>
			))}
		</ul>
	);
}

export function DecisionChecks({ d }: { d: EngineDecisionDto }) {
	const t = useT();
	const c = d.checks;
	const phaseKey = {
		ramp_in: "rampIn",
		build: "build",
		deload: "deload",
	} as const;
	const lines = [
		c.week != null && c.weeks != null && c.phase
			? format(t.adapt.rules.week, {
					week: c.week,
					weeks: c.weeks,
					phase: c.reactiveDeload
						? t.today.reactiveDeload
						: t.phase[phaseKey[c.phase]],
				})
			: null,
		c.ramp ? format(t.adapt.rules.ramp, c.ramp) : null,
		c.ramp ? t.adapt.rules.rampRest : null,
		c.reactiveDeload ? t.adapt.rules.reactiveDeload : null,
		deloadText(t, c.deload),
		c.plateaus.length
			? format(t.adapt.rules.plateaus, {
					names: c.plateaus.map((id) => d.names[id] ?? id).join(", "),
				})
			: t.adapt.rules.plateauNone,
		c.readiness === "low"
			? t.adapt.rules.readinessLow
			: c.readiness === "normal"
				? t.adapt.rules.readinessNormal
				: t.adapt.rules.readinessNone,
	].filter((x): x is string => x != null);
	return (
		<ul className="list-disc space-y-1 pl-5 text-sm">
			{lines.map((l) => (
				<li key={l}>{l}</li>
			))}
		</ul>
	);
}

/** Why a decision isn't simply the log written at the finish (null when it is). */
export function decisionNote(t: Messages, d: EngineDecisionDto): string | null {
	if (d.edited)
		return d.recorded ? t.adapt.history.editedSnapshot : t.adapt.history.edited;
	return d.recorded ? null : t.adapt.rules.live;
}

/** After a workout (the session page): what the engine set for next time. */
export function NextTimeCard({ decision }: { decision: EngineDecisionDto }) {
	const t = useT();
	const note = decisionNote(t, decision);
	return (
		<Card className="border-primary/60">
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<h2 className="flex flex-wrap items-center gap-2 font-bold">
						{t.adapt.history.title}
						<SourceTag kind="rules" />
					</h2>
					<p className="mt-0.5 text-muted-foreground text-xs">
						{t.adapt.history.note}
					</p>
					{note && (
						<p className="mt-0.5 font-medium text-primary-ink text-xs">
							{note}
						</p>
					)}
				</div>
				<SourceInfo />
			</div>
			<DecisionList d={decision} />
			<Link
				to="/adapt"
				className="mt-1 flex min-h-11 items-center gap-1 font-semibold text-primary-ink text-sm"
			>
				{t.adapt.title}
				<ChevronRight className="size-4" aria-hidden />
			</Link>
		</Card>
	);
}

// --- Today --------------------------------------------------------------------------------

/** One line for the AI coach: off, on, the next automatic review, the last run. */
function aiShort(t: Messages, ai: AdaptDto["ai"]): string {
	if (!ai.enabled) return t.adapt.ai.shortOff;
	const head = ai.nextReview
		? format(t.adapt.ai.shortAuto, {
				when: ai.nextReview.due
					? t.adapt.ai.dueNow
					: when(ai.nextReview.at, ai.tz),
			})
		: ai.reviewAvailable
			? t.adapt.ai.shortManual
			: t.adapt.ai.shortAsk;
	const last = ai.lastCall
		? ai.lastCall.state === "running"
			? t.adapt.ai.shortRunning
			: format(t.adapt.ai.shortLast, {
					when: fmt.date(ai.lastCall.at, { day: "numeric", month: "short" }),
				})
		: t.adapt.ai.neverRunShort;
	return `${head} · ${last}`;
}

/** Today: the two layers and their timing, linking to the full page. */
export function AdaptCard({ now }: { now: number }) {
	const t = useT();
	const boot = useApp((s) => s.boot);
	const { data, error } = useFetch<AdaptDto>("/api/adapt");
	const health = boot?.goal === "health";
	let rules: string;
	let rulesNext: string | null = null;
	if (health) {
		const checkins = boot?.health?.profile.checkinMode !== "off";
		const last = data?.health ? healthLastAt(data.health, checkins) : null;
		rules = data
			? last != null
				? format(t.adapt.health.short, { when: fmt.date(last) })
				: t.adapt.health.never
			: checkins
				? t.adapt.health.what
				: t.adapt.health.whatNoCheckin;
	} else {
		const d = data?.rules.last;
		rules = data
			? d
				? format(
						changedCount(d.exercises)
							? t.adapt.rules.short
							: t.adapt.rules.shortNone,
						{ when: fmt.date(d.finishedAt), n: changedCount(d.exercises) },
					)
				: t.adapt.rules.neverRan
			: t.adapt.rules.what;
		rulesNext = nextWorkoutText(t, boot, now);
	}
	return (
		<Link
			to="/adapt"
			aria-label={t.adapt.open}
			className="block rounded-2xl border bg-card p-4"
		>
			<span className="flex items-center gap-2">
				<span className="flex-1 font-semibold">
					{health ? t.adapt.weekTitle : t.adapt.title}
				</span>
				<ChevronRight className="size-5 text-muted-foreground" aria-hidden />
			</span>
			<span className="mt-2 flex items-start gap-2 text-sm">
				<SourceTag kind="rules" className="mt-0.5 min-w-14 justify-center" />
				<span className="min-w-0">
					<span className="block">{rules}</span>
					{rulesNext && (
						<span className="block text-muted-foreground text-xs">
							{rulesNext}
						</span>
					)}
				</span>
			</span>
			<span className="mt-2 flex items-start gap-2 text-sm">
				<SourceTag kind="ai" className="mt-0.5 min-w-14 justify-center" />
				<span className="min-w-0">
					{data ? aiShort(t, data.ai) : error ? t.adapt.unavailable : "…"}
				</span>
			</span>
		</Link>
	);
}

/** Her next queue item, as the "next adjustment" line. */
export function healthNextText(t: Messages, boot: Bootstrap): string {
	const h = boot.health;
	const q = h?.queue.find((x) => x.id === h.nextUp);
	const base = q
		? format(t.adapt.health.next, { item: itemTitle(t, q) })
		: t.adapt.health.nextAny;
	return h?.profile.checkinMode !== "off" && q
		? `${base} ${t.adapt.health.nextCheckin}`
		: base;
}
