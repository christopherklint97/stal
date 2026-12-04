// Personal records. Runs on the phone (in-session alerts, offline) and on the server (the
// stored PR history), from the same code so both agree.
// e1RM comes from src/engine/e1rm.ts (02 §8.1). Warm-up sets never count.

import { e1rmOfSet } from "./e1rm.ts";
import { isTimedSet } from "./timed.ts";

export type PrKind = "e1rm" | "weight" | "reps" | "volume";

/** Display priority: the first kind a set beats is the headline. */
export const PR_PRIORITY: readonly PrKind[] = [
	"e1rm",
	"weight",
	"reps",
	"volume",
];

/** Rep PRs ("best weight for exactly N reps") are tracked up to this many reps. */
export const REP_PR_MAX = 12;

export type PrSet = {
	id: string;
	sessionId: string;
	weightKg: number | null;
	reps: number | null;
	rpe?: number | null;
	rir?: number | null;
	setType: string;
	completedAt: number | null;
	/** Timed sets (holds, carries) never count for records. */
	seconds?: number | null;
	targetSeconds?: number | null;
};

export type Bests = {
	/** Qualifying sets seen so far; PRs need history to beat. */
	count: number;
	/** The first session with a qualifying set: it sets the baseline, so it has no PRs. */
	firstSessionId: string | null;
	e1rm: number | null;
	weight: number | null;
	volume: number | null;
	/** Best weight for exactly N reps. */
	reps: Record<number, number>;
};

export type PrHit = {
	kind: PrKind;
	reps: number | null;
	value: number;
	previous: number | null;
};

const EPS = 0.001;

export function emptyBests(): Bests {
	return {
		count: 0,
		firstSessionId: null,
		e1rm: null,
		weight: null,
		volume: null,
		reps: {},
	};
}

/** Done, not a warm-up, with a load and reps. Bodyweight sets without load are skipped. */
export function qualifies(set: PrSet): boolean {
	return (
		set.completedAt != null &&
		set.setType !== "warmup" &&
		!isTimedSet(set) &&
		set.weightKg != null &&
		set.weightKg > 0 &&
		set.reps != null &&
		set.reps >= 1
	);
}

/** What this set beats. Nothing until there is history: the first session sets the baseline. */
export function prsForSet(bests: Bests, set: PrSet): PrHit[] {
	if (
		!qualifies(set) ||
		bests.count === 0 ||
		set.sessionId === bests.firstSessionId
	)
		return [];
	const w = set.weightKg as number;
	const r = set.reps as number;
	const hits: PrHit[] = [];
	const est = e1rmOfSet(set);
	if (est != null && bests.e1rm != null && est > bests.e1rm + EPS)
		hits.push({ kind: "e1rm", reps: null, value: est, previous: bests.e1rm });
	if (bests.weight != null && w > bests.weight + EPS)
		hits.push({ kind: "weight", reps: null, value: w, previous: bests.weight });
	const prevAtReps = bests.reps[r];
	if (r <= REP_PR_MAX && prevAtReps != null && w > prevAtReps + EPS)
		hits.push({ kind: "reps", reps: r, value: w, previous: prevAtReps });
	const vol = w * r;
	if (bests.volume != null && vol > bests.volume + EPS)
		hits.push({
			kind: "volume",
			reps: null,
			value: vol,
			previous: bests.volume,
		});
	return hits;
}

/** Bests after this set. */
export function applySet(bests: Bests, set: PrSet): Bests {
	if (!qualifies(set)) return bests;
	const w = set.weightKg as number;
	const r = set.reps as number;
	const est = e1rmOfSet(set);
	const reps = { ...bests.reps };
	if (r <= REP_PR_MAX && (reps[r] == null || w > reps[r])) reps[r] = w;
	return {
		count: bests.count + 1,
		firstSessionId: bests.firstSessionId ?? set.sessionId,
		e1rm: est != null ? Math.max(bests.e1rm ?? 0, est) : bests.e1rm,
		weight: Math.max(bests.weight ?? 0, w),
		volume: Math.max(bests.volume ?? 0, w * r),
		reps,
	};
}

/** Chronological order: completion time, then id for a stable tie-break. */
export function byCompletion(a: PrSet, b: PrSet): number {
	return (a.completedAt ?? 0) - (b.completedAt ?? 0) || (a.id < b.id ? -1 : 1);
}

export type PrEvent = PrHit & {
	setId: string;
	sessionId: string;
	weightKg: number;
	achievedAt: number;
};

/** Replay an exercise's sets in order: final bests plus every PR event along the way. */
export function replay(sets: readonly PrSet[]): {
	bests: Bests;
	events: PrEvent[];
} {
	let bests = emptyBests();
	const events: PrEvent[] = [];
	for (const set of [...sets].sort(byCompletion)) {
		for (const hit of prsForSet(bests, set)) {
			events.push({
				...hit,
				setId: set.id,
				sessionId: set.sessionId,
				weightKg: set.weightKg as number,
				achievedAt: set.completedAt as number,
			});
		}
		bests = applySet(bests, set);
	}
	return { bests, events };
}

/** The headline hit of a set (highest priority kind). */
export function headline(hits: readonly PrHit[]): PrHit | null {
	for (const kind of PR_PRIORITY) {
		const hit = hits.find((h) => h.kind === kind);
		if (hit) return hit;
	}
	return null;
}
