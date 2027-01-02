// The week as a bucket (research 05 §3.3, §3.4, §6.2): an ordered queue of sessions with a
// suggested day each. "Next up" is the first one not done; missed sessions reshuffle into the
// days that are left and never pile up or carry over into next week.
import type { SessionKind } from "./checkin.ts";
import {
	activityTier,
	balanceTarget,
	HEALTH,
	type HealthMode,
	type HealthProfile,
	levelForDay,
	type Modality,
	modeNotes,
	type Weekday,
} from "./profile.ts";

export const ACTIVITY_KINDS = [
	"brisk_walk",
	"easy_run",
	"walk_run",
	"cycling",
	"swimming",
	"dancing",
	"hiking",
	"stairs",
	"other",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export type Intensity = "easy" | "moderate" | "vigorous";

export const DEFAULT_INTENSITY: Record<ActivityKind, Intensity> = {
	brisk_walk: "moderate",
	easy_run: "vigorous",
	walk_run: "moderate",
	cycling: "moderate",
	swimming: "moderate",
	dancing: "moderate",
	hiking: "moderate",
	stairs: "vigorous",
	other: "moderate",
};

/** Movement minutes (§1.4): moderate counts once, vigorous twice, easy strolling not at all. */
export function movementMinutes(minutes: number, intensity: Intensity): number {
	return intensity === "vigorous"
		? minutes * HEALTH.vigorousWeight
		: intensity === "moderate"
			? minutes
			: 0;
}

const MODALITY_KIND: Partial<Record<Modality, ActivityKind>> = {
	walking: "brisk_walk",
	cycling: "cycling",
	swimming: "swimming",
	dancing: "dancing",
	hiking: "hiking",
};

/** Aerobic modalities she likes and doesn't dislike; brisk walking when nothing else fits. */
export function modalities(p: Pick<HealthProfile, "prefs">): ActivityKind[] {
	const out = p.prefs.likes
		.filter((m) => !p.prefs.dislikes.includes(m))
		.map((m) => MODALITY_KIND[m])
		.filter((k): k is ActivityKind => Boolean(k));
	if (out.length === 0 && !p.prefs.dislikes.includes("walking"))
		out.push("brisk_walk");
	if (out.length === 0) out.push("cycling");
	return [...new Set(out)];
}

export type QueueItem = {
	id: string;
	kind: SessionKind;
	label: "A" | "B" | "C" | null;
	minutes: number;
	/** Aerobic sessions: what kind of movement. */
	modality: ActivityKind | null;
	day: Weekday;
	version: "full" | "short";
	status: "planned" | "skipped";
	/** Set by the reshuffle when the week no longer has room for it. */
	dropped?: boolean;
	/** She moved it or changed its version or modality: a refit keeps it as it is. */
	edited?: boolean;
	/**
	 * She added it on top of her week: it keeps its day (a reshuffle never moves or drops it),
	 * is only next up on its day, and her week's completion doesn't count it.
	 */
	extra?: boolean;
};

export type Targets = {
	aerobicMin: number;
	strengthN: number;
	mobilityN: number;
	balanceN: number;
};

export type WeekPlan = {
	weekStart: string;
	targets: Targets;
	queue: QueueItem[];
	reasons: string[];
};

export type WeekHistory = {
	targets: Targets;
	movementMin: number;
	/** Share of the week's queue she did (0–1). */
	completion: number;
};

export type PlanInput = {
	profile: HealthProfile;
	mode: HealthMode;
	weekStart: string;
	last: WeekHistory | null;
	before: WeekHistory | null;
	/** 7-day energy under the 28-day mean (§6.4): hold the ramp. */
	energyLow: boolean;
	/** PERSISTENT_LOW_ENERGY: two short strength sessions and easy walks, no ramp. */
	maintenance: boolean;
	/** Days since she last moved (null: never); 14+ is a re-entry. */
	daysOff: number | null;
	/**
	 * The walk-to-run path (§3.3): "setup" while the run plan isn't started, "active" with
	 * runs from it, "held" while her mode pauses them (they become walks). `runMinutes` is the
	 * run plan's minutes this week; walks fill the rest of the aerobic target.
	 */
	run?: { path: "setup" | "active" | "held"; runMinutes: number } | null;
	/** "Legs and glutes first" applies (her choice, and nothing holds it back). */
	glutes?: boolean;
};

const round5 = (n: number) => Math.round(n / 5) * 5;

function aerobicBase(i: PlanInput, reasons: string[]): number {
	const { profile: p, last, before } = i;
	if (i.maintenance) {
		// Keep things light while energy is persistently low: no ramp (§6.4).
		reasons.push("MAINTENANCE");
		return Math.min(
			last?.targets.aerobicMin ?? HEALTH.startBase[activityTier(p)],
			90,
		);
	}
	if (!last) {
		const base = HEALTH.startBase[activityTier(p)];
		reasons.push("START_BASE");
		return p.activity.walk30 === "no" ? Math.min(base, 60) : base;
	}
	const prev = last.targets.aerobicMin;
	if (i.daysOff != null && i.daysOff >= HEALTH.reentryDays) {
		reasons.push("REENTRY");
		return Math.max(round5((prev * 2) / 3), 30);
	}
	if (last.completion >= 0.7 && !i.energyLow) {
		const ramp = last.completion >= 0.9 ? HEALTH.rampMax : HEALTH.rampMin;
		reasons.push("RAMP");
		return Math.min(
			round5(Math.max(last.movementMin, prev) + ramp),
			HEALTH.aerobicTarget,
		);
	}
	if (last.completion < 0.5 && before && before.completion < 0.5) {
		reasons.push("RIGHT_SIZE");
		// Sized to what she managed, never above last week's target or the guideline.
		return Math.min(
			Math.max(round5(last.movementMin * 1.1), 30),
			prev,
			HEALTH.aerobicTarget,
		);
	}
	reasons.push(i.energyLow ? "HOLD_ENERGY" : "HOLD");
	return prev;
}

/** Strength days spread through her available days (Mon S-A, Fri S-B, ...). */
function spread(days: Weekday[], n: number): Weekday[] {
	const out: Weekday[] = [];
	for (let i = 0; i < n && i < days.length; i++) {
		const idx = Math.min(Math.round((i * days.length) / n), days.length - 1);
		const d = days[idx] as Weekday;
		if (!out.includes(d)) out.push(d);
	}
	return out;
}

type GymWeek = Pick<HealthProfile, "equipment" | "gymDays">;
const isGymDay = (p: GymWeek, d: Weekday) => levelForDay(p, d) === "gym";

/** Every way to pick `n` of the days, earliest first. */
function choose(days: readonly Weekday[], n: number): Weekday[][] {
	if (n === 0) return [[]];
	return days.flatMap((d, i) =>
		choose(days.slice(i + 1), n - 1).map((rest) => [d, ...rest]),
	);
}

/**
 * Strength days when some of her days are gym days. The gym day is the heavy one for the legs,
 * so it is always used, and the day after it is never a strength day (weeks repeat: Monday comes
 * after Sunday). Then: no two in a row, as many gym days as that leaves room for, and the days as
 * far apart as they go. A third session only comes where all of them have a day between.
 */
function gymSpread(days: readonly Weekday[], p: GymWeek, n: number): Weekday[] {
	const count = Math.min(n, days.length);
	if (count <= 1) return days.filter((d) => isGymDay(p, d)).slice(0, 1);
	let best: { days: Weekday[]; score: number[] } | null = null;
	for (const c of choose(days, count)) {
		const gaps = c.map(
			(d, i) => ((c[(i + 1) % c.length] as number) - d + 7) % 7 || 7,
		);
		const gym = c.filter((d) => isGymDay(p, d)).length;
		if (gym === 0) continue;
		if (c.some((d, i) => isGymDay(p, d) && gaps[i] === 1)) continue;
		const inRow = gaps.filter((g) => g === 1).length;
		if (count > HEALTH.strengthN && inRow > 0) continue;
		const score = [-inRow, gym, Math.min(...gaps)];
		const at = score.findIndex((x, i) => x !== best?.score[i]);
		if (!best || (at >= 0 && (score[at] ?? 0) > (best.score[at] ?? 0)))
			best = { days: c, score };
	}
	return best?.days ?? gymSpread(days, p, count - 1);
}

/** `plan_week` (§6.2): targets from what she actually did, then the queue for her days. */
export function planWeek(i: PlanInput): WeekPlan {
	const { profile: p, mode } = i;
	const reasons: string[] = [];
	const days = [...new Set(p.days)].sort((a, b) => a - b) as Weekday[];
	const cap = p.minutes;
	if (mode === "blocked" || days.length === 0)
		return {
			weekStart: i.weekStart,
			targets: { aerobicMin: 0, strengthN: 0, mobilityN: 0, balanceN: 0 },
			queue: [],
			reasons: [mode === "blocked" ? "SCREEN_BLOCKED" : "NO_DAYS"],
		};

	let base = aerobicBase(i, reasons);
	let strengthN = days.length >= 2 ? HEALTH.strengthN : 1;
	// With legs and glutes first, a third session: when she trains four days or more and has done
	// most of both of the last two weeks, so never in her first two.
	if (
		i.glutes &&
		days.length >= 4 &&
		!i.energyLow &&
		(i.last?.completion ?? 0) >= 0.7 &&
		(i.before?.completion ?? 0) >= 0.7 &&
		(i.daysOff ?? 0) < HEALTH.welcomeBackDays
	)
		strengthN = HEALTH.strengthNMax;
	if (i.maintenance) strengthN = Math.min(strengthN, 2);
	const withGym = days.some((d) => isGymDay(p, d));
	const sDays = withGym
		? gymSpread(days, p, strengthN)
		: spread(days, strengthN);
	if (withGym) strengthN = sDays.length;
	const mobilityN = i.maintenance ? 0 : HEALTH.mobilityN;
	const balanceN = balanceTarget(p);

	// Time budget: strength first, then aerobic, then mobility (§6.2 step 3).
	const short =
		i.maintenance || (i.daysOff != null && i.daysOff >= HEALTH.welcomeBackDays);
	// Room for a mobility cool-down on strength days when sessions are long (§3.3 templates).
	const fullMin = Math.min(cap >= 40 ? cap - 10 : cap, 45);
	const strengthMin = short ? 10 : fullMin;
	// From one weekly gym day to the next is no time away: that session stays whole.
	const shortOn = (d: Weekday) =>
		short &&
		(i.maintenance ||
			!isGymDay(p, d) ||
			(i.daysOff as number) >= HEALTH.reentryDays);
	const budget = days.length * cap;
	const need = strengthN * strengthMin + base + mobilityN * HEALTH.mobilityMin;
	const target = base;
	// Short of time the walks go into everyday life and home strength gets shorter. A trip to the
	// gym keeps her minutes.
	const minutesOn = (d: Weekday) => {
		const m = shortOn(d) ? 10 : isGymDay(p, d) ? fullMin : strengthMin;
		return need > budget && !isGymDay(p, d) ? Math.min(m, 20) : m;
	};
	if (need > budget) {
		base = Math.max(
			budget -
				sDays.reduce<number>((n, d) => n + minutesOn(d), 0) -
				mobilityN * 5,
			0,
		);
		reasons.push("AEROBIC_VIA_EVERYDAY");
	}

	const used = new Map<Weekday, number>();
	const add = (d: Weekday, m: number) => used.set(d, (used.get(d) ?? 0) + m);
	const room = (d: Weekday) => cap - (used.get(d) ?? 0);
	const queue: QueueItem[] = [];

	for (const [n, d] of sDays.entries()) {
		const label = (["A", "B", "C"] as const)[n] ?? "A";
		const m = minutesOn(d);
		queue.push({
			id: `S-${label}`,
			kind: "strength",
			label,
			minutes: m,
			modality: null,
			day: d,
			version: shortOn(d) ? "short" : "full",
			status: "planned",
		});
		add(d, m);
	}

	// Mobility after strength or on non-strength days; folded into a cool-down if no room.
	const free = days.filter((d) => !sDays.includes(d));
	let placed = 0;
	for (const d of [...sDays, ...free]) {
		if (placed >= mobilityN) break;
		if (room(d) < HEALTH.mobilityMin) continue;
		placed += 1;
		queue.push({
			id: `M${placed}`,
			kind: "mobility",
			label: null,
			minutes: HEALTH.mobilityMin,
			modality: null,
			day: d,
			version: "full",
			status: "planned",
		});
		add(d, HEALTH.mobilityMin);
	}
	// Aerobic sessions on the other days first, then alongside strength when it fits.
	const kinds = modalities(p);
	const order = [...free, ...sDays];
	const walkMax = p.activity.walk30 === "no" ? 15 : cap;
	// Walk–run sessions replace walks (§3.3); they come from the run plan, not this queue.
	const runMin = i.run && i.run.path !== "setup" ? i.run.runMinutes : 0;
	let left = Math.max(0, base - runMin);
	let w = 0;
	for (const d of order) {
		if (left < 10) break;
		const m = Math.min(left, room(d), walkMax);
		if (m < 10) continue;
		w += 1;
		queue.push({
			id: `W${w}`,
			kind: "aerobic",
			label: null,
			minutes: round5(m),
			modality: kinds[(w - 1) % kinds.length] ?? "brisk_walk",
			day: d,
			version: "full",
			status: "planned",
		});
		add(d, m);
		left -= m;
	}
	if (left >= 10 && !reasons.includes("AEROBIC_VIA_EVERYDAY"))
		reasons.push("AEROBIC_VIA_EVERYDAY");

	if (placed < mobilityN) reasons.push("MOBILITY_IN_COOLDOWN");
	for (const m of modeNotes(p, Date.parse(`${i.weekStart}T12:00:00Z`)))
		reasons.push(`MODE_${m.toUpperCase()}`);
	if (i.run?.path === "setup") reasons.push("RUN_PATH_AFTER_WALKING");
	if (i.run?.path === "active") reasons.push("RUN_PATH_RUNS");
	if (i.run?.path === "held") reasons.push("RUN_PATH_HELD");

	return {
		weekStart: i.weekStart,
		targets: { aerobicMin: target, strengthN, mobilityN, balanceN },
		queue: sortQueue(queue),
		reasons,
	};
}

// Lift before run on a shared day (02 §8.6), then walks, then mobility.
const KIND_ORDER: Record<SessionKind, number> = {
	strength: 0,
	run: 1,
	aerobic: 2,
	mobility: 3,
};

/** The queue id of the run plan's run with this index this week (R1, R2, ...). */
export const runItemId = (index: number) => `R${index + 1}`;

/** The run plan index behind a run's queue id, or null for any other item. */
export function runIndexOf(id: string): number | null {
	const m = /^R([1-9]\d*)$/.exec(id);
	return m ? Number(m[1]) - 1 : null;
}

export const sortQueue = (q: QueueItem[]) =>
	[...q].sort(
		(a, b) => a.day - b.day || KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
	);

export type Reshuffled = { queue: QueueItem[]; reasons: string[] };

/**
 * Mid-week reshuffle (§3.4): when sessions were missed, fit what's left into the days that
 * are left. Compresses in this order: drop mobility, shorten aerobic, strength to its short
 * version, merge into shared days; keeps at least one strength session (two when possible).
 * Never two strength sessions on one day, never a double "catch-up" day, and no strength the day
 * after a heavy leg day: `rest` is that day when she has done one (a saved workout counts too).
 * A session with no other day left then leaves the week; one she moved there herself stays. The
 * gym session keeps its day and its length; what she missed at home is left out before it.
 */
export function reshuffle(
	queue: readonly QueueItem[],
	done: ReadonlySet<string>,
	today: Weekday,
	p: Pick<HealthProfile, "days" | "minutes"> & GymWeek,
	strengthDoneToday: boolean,
	rest: ReadonlySet<number> = new Set(),
): Reshuffled {
	const remaining = queue.filter(
		(q) => !done.has(q.id) && q.status === "planned" && !q.dropped && !q.extra,
	);
	// A strength session she added stays on its day: no planned one goes there too.
	const extraStrength = queue
		.filter(
			(q) =>
				q.extra &&
				q.kind === "strength" &&
				q.status === "planned" &&
				!done.has(q.id),
		)
		.map((q) => q.day);
	const missed = remaining.some((q) => q.day < today);
	const clash =
		strengthDoneToday &&
		remaining.some((q) => q.kind === "strength" && q.day === today);
	const sore = remaining.some(
		(q) => q.kind === "strength" && !q.edited && rest.has(q.day),
	);
	if (!missed && !clash && !sore) return { queue: [...queue], reasons: [] };

	const days = [...new Set([today, ...p.days.filter((d) => d > today)])].sort(
		(a, b) => a - b,
	) as Weekday[];
	const cap = p.minutes;
	let items = remaining.map((q) => ({ ...q }));
	const reasons: string[] = [];
	let rested = false;
	let full = false;
	// A gym session stays on its gym day, as long as it is; the others find their days around it.
	const fixed = (q: QueueItem) =>
		q.kind === "strength" && isGymDay(p, q.day) && days.includes(q.day);

	const assign = (list: QueueItem[]): QueueItem[] | null => {
		const used = new Map<Weekday, number>();
		const sDays = new Set<Weekday>(extraStrength);
		const out: QueueItem[] = [];
		const room = (d: Weekday) => cap - (used.get(d) ?? 0);
		const put = (q: QueueItem, d: Weekday) => {
			used.set(d, (used.get(d) ?? 0) + q.minutes);
			out.push({ ...q, day: d });
		};
		const after = new Set<number>(rest);
		const strength = list.filter((x) => x.kind === "strength");
		for (const q of [
			...strength.filter(fixed),
			...strength.filter((x) => !fixed(x)),
		]) {
			// Strength sessions a day apart where possible (soft), never two on one day (hard).
			const open = days.filter(
				(d) =>
					!sDays.has(d) &&
					!(strengthDoneToday && d === today) &&
					room(d) >= q.minutes,
			);
			const ok = open.filter((d) => !after.has(d) || (q.edited && d === q.day));
			const apart = ok.filter(
				(d) => !sDays.has((d - 1) as Weekday) && !sDays.has((d + 1) as Weekday),
			);
			const d = fixed(q) && ok.includes(q.day) ? q.day : (apart[0] ?? ok[0]);
			if (d == null && (open.length > 0 || strength.some(fixed))) {
				if (open.length > 0) rested = true;
				else full = true;
				continue;
			}
			if (d == null) return null;
			if (isGymDay(p, d)) after.add(d + 1);
			sDays.add(d);
			put(q, d);
		}
		for (const q of list.filter((x) => x.kind !== "strength")) {
			const d =
				days.find((x) => !sDays.has(x) && room(x) >= q.minutes) ??
				days.find((x) => room(x) >= q.minutes);
			if (d == null) return null;
			put(q, d);
		}
		return out;
	};

	const steps: [string, (l: QueueItem[]) => QueueItem[] | null][] = [
		[
			"DROP_MOBILITY",
			(l) =>
				l.some((q) => q.kind === "mobility") ? dropLast(l, "mobility") : null,
		],
		[
			"SHORTEN_AEROBIC",
			(l) =>
				l.some((q) => q.kind === "aerobic" && q.minutes > 10)
					? l.map((q) =>
							q.kind === "aerobic"
								? { ...q, minutes: Math.max(10, round5(q.minutes * 0.6)) }
								: q,
						)
					: null,
		],
		[
			"STRENGTH_TO_SHORT",
			(l) =>
				l.some(
					(q) => q.kind === "strength" && q.version === "full" && !fixed(q),
				)
					? l.map((q) =>
							q.kind === "strength" && !fixed(q)
								? { ...q, version: "short" as const, minutes: 10 }
								: q,
						)
					: null,
		],
		[
			"DROP_AEROBIC",
			(l) =>
				l.some((q) => q.kind === "aerobic") ? dropLast(l, "aerobic") : null,
		],
		[
			"DROP_STRENGTH",
			(l) =>
				l.filter((q) => q.kind === "strength").length > 1
					? dropLast(l, "strength")
					: null,
		],
	];

	let placed = assign(items);
	for (const [code, fn] of steps) {
		while (!placed) {
			const next = fn(items);
			if (!next) break;
			items = next;
			if (!reasons.includes(code)) reasons.push(code);
			placed = assign(items);
		}
		if (placed) break;
	}
	if (rested) reasons.push("REST_AFTER_LEGS");
	if (full && !reasons.includes("DROP_STRENGTH")) reasons.push("DROP_STRENGTH");
	const byId = new Map((placed ?? []).map((q) => [q.id, q]));
	const out = queue.map((q) => {
		if (done.has(q.id) || q.status !== "planned" || q.dropped || q.extra)
			return { ...q };
		return byId.get(q.id) ?? { ...q, dropped: true };
	});
	return { queue: sortQueue(out), reasons };
}

function dropLast(list: QueueItem[], kind: SessionKind): QueueItem[] {
	const i = list.map((q) => q.kind).lastIndexOf(kind);
	return list.filter((_, j) => j !== i);
}

/**
 * "Next up": the first session not done, skipped or dropped, never a second strength today.
 * Runs keep the day the run plan gave them (never on consecutive days), so a run is only next
 * up on its own day, and so is a session she added on top of her week. `legsRest`: yesterday was
 * a heavy leg day, so today's is never strength; nothing else left means rest.
 */
export function nextUp(
	queue: readonly QueueItem[],
	done: ReadonlySet<string>,
	strengthDoneToday: boolean,
	today?: Weekday,
	legsRest = false,
): QueueItem | null {
	const open = queue.filter(
		(q) =>
			!done.has(q.id) &&
			q.status === "planned" &&
			!q.dropped &&
			((q.kind !== "run" && !q.extra) || q.day === today) &&
			// Her own extra or moved session for today stays hers to do.
			!(
				legsRest &&
				q.kind === "strength" &&
				!((q.extra || q.edited) && q.day === today)
			),
	);
	return (
		open.find((q) => !(strengthDoneToday && q.kind === "strength")) ??
		open[0] ??
		null
	);
}

/**
 * Runs came into her week or left it (Show running, research 05 §3.3): fit the walks to the
 * walk minutes of a fresh plan without touching her week. Strength and mobility stay as stored,
 * and so does every walk she moved, changed, skipped or did (`kept`); those walks count toward
 * the new total. The other walks are laid out again from the fresh plan's walks.
 */
export function refitWalks(
	stored: readonly QueueItem[],
	fresh: readonly QueueItem[],
	kept: ReadonlySet<string>,
): QueueItem[] {
	const keep = (q: QueueItem) =>
		q.kind !== "aerobic" ||
		q.extra ||
		q.edited ||
		q.status === "skipped" ||
		kept.has(q.id);
	const out = stored.filter(keep);
	const ids = new Set(out.map((q) => q.id));
	// A walk she added is on top of her minutes, never in place of a planned one.
	const walks = (q: readonly QueueItem[]) =>
		q
			.filter((x) => x.kind === "aerobic" && !x.extra)
			.reduce((n, x) => n + x.minutes, 0);
	let left = walks(fresh) - walks(out);
	let n = 0;
	for (const f of fresh) {
		if (f.kind !== "aerobic") continue;
		if (left < 10) break;
		const m = round5(Math.min(f.minutes, left));
		if (m < 10) continue;
		do n += 1;
		while (ids.has(`W${n}`));
		ids.add(`W${n}`);
		out.push({ ...f, id: `W${n}`, minutes: m });
		left -= m;
	}
	return sortQueue(out);
}
