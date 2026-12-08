// How a logged set reads on screens that only show it (history, the exercise page, last time in
// the logger). Holds and carries read in seconds and never with an effort rating, even when one
// was stored; bodyweight work reads "BW × 10" or "+10 kg × 8" (the kg is weight added, none or 0
// is bodyweight alone: isBodyweightLoad); lifts read kg × reps. Plain functions, so tests cover
// them without React.
import { addedKg } from "#/engine/settings.ts";
import { formatSeconds, timedPlanText } from "#/engine/timed.ts";
import { fmt, format, type Messages, messages } from "#/i18n/index.ts";

type Loggable = {
	weightKg: number | null;
	reps: number | null;
	rpe?: number | null;
	rir?: number | null;
	seconds?: number | null;
	targetSeconds?: number | null;
};

/** A bodyweight set's load, compact: "BW" alone, "+10" with weight added. */
const bwShort = (kg: number | null | undefined, t: Messages) => {
	const added = addedKg(kg);
	return added == null ? t.workout.bw : `+${fmt.kg(added)}`;
};

/** The load of a set: "82.5 kg", or for bodyweight work "BW" alone or "+10 kg" added. */
export function loadText(
	kg: number | null | undefined,
	bodyweight: boolean,
	t: Messages,
): string {
	if (!bodyweight) return `${fmt.kg(kg)} kg`;
	return addedKg(kg) == null ? t.workout.bw : `${bwShort(kg, t)} kg`;
}

/**
 * One set for the finished-workout page: "60 s" (timed), "82.5 kg × 8", "BW × 10" or
 * "+10 kg × 8" (bodyweight), and the effort labels to show after it ("RPE 8", "RIR 2").
 * `timed` comes from isTimedSet / isTimedEntry, `bodyweight` from isBodyweightLoad.
 */
export function setView(
	set: Loggable,
	timed: boolean,
	t: Messages,
	bodyweight = false,
): { value: string; effort: string[] } {
	if (timed)
		return {
			value: set.seconds != null ? formatSeconds(set.seconds) : "–",
			effort: [],
		};
	return {
		value: `${loadText(set.weightKg, bodyweight, t)} × ${set.reps ?? "–"}`,
		effort: [
			set.rpe != null ? format(t.common.rpe, { n: set.rpe }) : null,
			set.rir != null ? format(t.common.rir, { n: set.rir }) : null,
		].filter((x): x is string => x != null),
	};
}

/** Compact, for lists of sets: "60 s" (timed), "82.5×8", "BW×10" or "+10×8" (bodyweight). */
export function setShort(
	set: Loggable,
	timed: boolean,
	bodyweight = false,
	t: Messages = messages(),
): string {
	if (timed) return set.seconds != null ? formatSeconds(set.seconds) : "–";
	if (bodyweight) return `${bwShort(set.weightKg, t)}×${set.reps ?? "–"}`;
	return `${fmt.kg(set.weightKg)}×${set.reps ?? "–"}`;
}

/**
 * Last time's set beside the logger's row: "60 s" (timed), "82.5 × 8", "BW × 10" or
 * "+10 × 8" (bodyweight), or the reps alone.
 */
export function lastText(
	set: Loggable,
	timed: boolean,
	bodyweight = false,
	t: Messages = messages(),
): string | null {
	if (timed) return set.seconds != null ? formatSeconds(set.seconds) : null;
	if (bodyweight) return `${bwShort(set.weightKg, t)} × ${set.reps ?? "–"}`;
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
