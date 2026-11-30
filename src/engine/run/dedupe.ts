// One run, one row: the same activity can arrive as a FIT upload, a Garmin pull and a typed-in
// entry. Design choice: a watch recording of the same run starts within 2 minutes and covers
// the same distance (±2 %, at least ±100 m); a typed-in run on the same local day within 5 %
// of the distance (or 10 % of the time without one) is that run too, and the file fills it in.

export const START_TOLERANCE_MS = 120_000;
export const DISTANCE_TOLERANCE = { pct: 0.02, minM: 100 } as const;
export const MANUAL_TOLERANCE = { distancePct: 0.05, timePct: 0.1 } as const;

export type MatchRun = {
	id: string;
	source: "manual" | "fit" | "garmin_api";
	startedAt: number;
	/** Local day of the start (days.ts). */
	day: number;
	distanceM: number | null;
	durationS: number;
};

export type Match =
	| { kind: "duplicate"; id: string }
	| { kind: "enrich"; id: string }
	| null;

const close = (a: number, b: number, pct: number, min = 0) =>
	Math.abs(a - b) <= Math.max(min, pct * Math.max(a, b));

/** Is `incoming` (a device recording) already logged? */
export function matchRun(
	incoming: Omit<MatchRun, "id" | "source">,
	existing: readonly MatchRun[],
): Match {
	for (const r of existing) {
		if (r.source === "manual") continue;
		if (Math.abs(r.startedAt - incoming.startedAt) > START_TOLERANCE_MS)
			continue;
		if (
			r.distanceM == null ||
			incoming.distanceM == null ||
			close(
				r.distanceM,
				incoming.distanceM,
				DISTANCE_TOLERANCE.pct,
				DISTANCE_TOLERANCE.minM,
			)
		)
			return { kind: "duplicate", id: r.id };
	}
	for (const r of existing) {
		if (r.source !== "manual" || r.day !== incoming.day) continue;
		const same =
			r.distanceM != null && incoming.distanceM != null
				? close(r.distanceM, incoming.distanceM, MANUAL_TOLERANCE.distancePct)
				: close(r.durationS, incoming.durationS, MANUAL_TOLERANCE.timePct);
		if (same) return { kind: "enrich", id: r.id };
	}
	return null;
}
