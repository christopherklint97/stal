// How a logged set reads on screens that only show it (history, the exercise page, last time in
// the logger). Holds and carries read in seconds and never with an effort rating, even when one
// was stored; lifts read kg × reps. Plain functions, so tests cover them without React.
import { formatSeconds, timedPlanText } from "#/engine/timed.ts";
import { fmt, format, type Messages } from "#/i18n/index.ts";

type Loggable = {
	weightKg: number | null;
	reps: number | null;
	rpe?: number | null;
	rir?: number | null;
	seconds?: number | null;
	targetSeconds?: number | null;
};

/**
 * One set for the finished-workout page: "60 s" (timed) or "82.5 kg × 8", and the effort
 * labels to show after it ("RPE 8", "RIR 2"). `timed` comes from isTimedSet / isTimedEntry.
 */
export function setView(
	set: Loggable,
	timed: boolean,
	t: Messages,
): { value: string; effort: string[] } {
	if (timed)
		return {
			value: set.seconds != null ? formatSeconds(set.seconds) : "–",
			effort: [],
		};
	return {
		value: `${fmt.kg(set.weightKg)} kg × ${set.reps ?? "–"}`,
		effort: [
			set.rpe != null ? format(t.common.rpe, { n: set.rpe }) : null,
			set.rir != null ? format(t.common.rir, { n: set.rir }) : null,
		].filter((x): x is string => x != null),
	};
}

/** Compact, for lists of sets: "60 s" (timed) or "82.5×8". */
export function setShort(set: Loggable, timed: boolean): string {
	if (timed) return set.seconds != null ? formatSeconds(set.seconds) : "–";
	return `${fmt.kg(set.weightKg)}×${set.reps ?? "–"}`;
}

/** Last time's set beside the logger's row: "60 s" (timed), "82.5 × 8", or the reps alone. */
export function lastText(set: Loggable, timed: boolean): string | null {
	if (timed) return set.seconds != null ? formatSeconds(set.seconds) : null;
	return set.weightKg
		? `${fmt.kg(set.weightKg)} × ${set.reps ?? "–"}`
		: `${set.reps ?? "–"}`;
}

/**
 * A planned exercise in one line: "3 × 6–8 · RIR 2 · rest 3:00". A hold or carry (`seconds`,
 * its target per set) reads "3 × 30 s · rest 1:00": no reps and no RIR.
 */
export function prescriptionText(
	e: {
		sets: number;
		repMin: number;
		repMax: number;
		targetRir: number | null;
		restSeconds: number;
	},
	t: Messages,
	seconds: number | null = null,
): string {
	const rest = format(t.common.rest, { time: fmt.clock(e.restSeconds) });
	if (seconds != null) return `${timedPlanText(e.sets, seconds)} · ${rest}`;
	const reps =
		e.repMin === e.repMax ? String(e.repMin) : `${e.repMin}–${e.repMax}`;
	return [
		`${e.sets} × ${reps}`,
		e.targetRir != null ? format(t.common.rir, { n: e.targetRir }) : null,
		rest,
	]
		.filter(Boolean)
		.join(" · ");
}
