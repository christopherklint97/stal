// Response shapes shared by the server (src/server/*) and the app.

import type { RunLap, RunPlanConfig, RunSeries } from "#/db/schema/running.ts";
import type { Group } from "#/engine/comeback.ts";
import type { DeloadCheck } from "#/engine/fatigue.ts";
import type {
	DailyCheckin,
	DayAdjustment,
	EnergyPattern,
	WellnessFlag,
} from "#/engine/health/checkin.ts";
import type {
	Goal as GoalProfile,
	HealthMode,
	HealthProfile,
} from "#/engine/health/profile.ts";
import type { Reminder } from "#/engine/health/reminders.ts";
import type { PlannedExercise, SessionPlan } from "#/engine/health/session.ts";
import type {
	ActivityKind,
	Intensity,
	QueueItem,
	Targets,
} from "#/engine/health/week.ts";
import type { PlateauFix } from "#/engine/plateau.ts";
import type { LiftState, Progression, Reason } from "#/engine/progression.ts";
import type { Checkin } from "#/engine/readiness.ts";
import type { Bests, PrKind } from "#/engine/records.ts";
import type { Region } from "#/engine/red-flags.ts";
import type { Gate, PainArea } from "#/engine/run/pain-gate.ts";
import type {
	Goal,
	Level,
	LogEntry,
	Phase,
	PlannedRun,
	RunType,
	Timeline,
} from "#/engine/run/plan.ts";
import type { CalendarItem, Collision } from "#/engine/run/schedule.ts";
import type { Exposure } from "#/engine/run/strength.ts";
import type { GymSettings, LoadType, UiPrefs } from "#/engine/settings.ts";
import type { Insight, LiftTrend, Period, WeekFacts } from "#/engine/stats.ts";
import type { Locale } from "#/i18n/locale.ts";
import type { EntryRow, SessionRow, SetRow, SetType } from "./sync-ops.ts";

export type ExerciseSummary = {
	id: string;
	name: string;
	category: string;
	equipment: string | null;
	loadType: LoadType;
	mechanic: string | null;
	/** Logged in seconds: a hold or a carry (src/engine/timed.ts). */
	timed?: boolean;
	primary: string[];
	secondary: string[];
	custom: boolean;
	archived: boolean;
};

export type RoutineExerciseDto = {
	id: string;
	exerciseId: string;
	position: number;
	supersetGroup: string | null;
	sets: number;
	repMin: number;
	repMax: number;
	targetRir: number | null;
	targetLoadKg: number | null;
	restSeconds: number;
	warmup: boolean;
	role: "main" | "secondary" | "accessory";
	notes: string;
};

export type RoutineDto = {
	id: string;
	name: string;
	notes: string;
	programmeId: string | null;
	week: number | null;
	day: number | null;
	exercises: RoutineExerciseDto[];
};

export type ProgrammeWeekMeta = {
	week: number;
	phase: "ramp_in" | "build" | "deload";
	loadMultiplier: number;
	/** A reactive deload was applied to this week (signals agreed). */
	reactiveDeload?: boolean;
};

export type WeekProgress = {
	week: number;
	plannedSessions: number;
	doneSessions: number;
	plannedSets: number;
	doneSets: number;
};

export type ProgrammeDto = {
	id: string;
	name: string;
	daysPerWeek: number;
	startDate: string;
	weeks: ProgrammeWeekMeta[];
	/** Estimated current e1RM per main-lift exercise id (from the setup baselines). */
	baselineE1rm: Record<string, number>;
	rationale: string[];
	/** Week of the next session not done (null when every session is done). */
	currentWeek: number | null;
	/** Days the plan has slid behind its start date (missed days shift, never skip). */
	shiftDays: number;
	/** Weekly direct-set targets per group for the current week. */
	targets: Record<string, number> | null;
	progress: WeekProgress[];
	/** The next block can be generated (last week under way or done). */
	blockAvailable: boolean;
	sessions: (RoutineDto & {
		week: number;
		day: number;
		doneSessionId: string | null;
		/** The local day it was done, YYYY-MM-DD. */
		doneOn?: string | null;
	})[];
	/**
	 * Lifting weekdays (Mon = 0): his standing pattern (`fixed` once he or the run plan set it,
	 * else the default for his days a week) and one-off moves by week (Monday, YYYY-MM-DD).
	 * Optional: a copy cached by an older build has none.
	 */
	schedule?: {
		weekdays: number[];
		fixed: boolean;
		weeks: Record<string, number[]>;
	};
	/** Finished sessions of the last two weeks, oldest first. */
	recent?: {
		id: string;
		title: string;
		date: string;
		minutes: number;
		sets: number;
		exercises: number;
		/** An extra workout, on top of the plan. */
		extra?: boolean;
	}[];
	/**
	 * This week's extra workouts on top of the plan: one of the programme week's sessions
	 * (`routineId`, by its place `slot`) again on a day. Doing one never uses up the next
	 * planned session. Optional: a copy cached by an older build has none.
	 */
	extras?: {
		id: string;
		date: string;
		slot: number;
		name: string;
		routineId: string | null;
		doneSessionId: string | null;
	}[];
};

export type LastPerformance = {
	sessionId: string;
	startedAt: number;
	sets: {
		setType: SetType;
		weightKg: number | null;
		reps: number | null;
		rpe: number | null;
		rir: number | null;
		/** Held or carried, for timed exercises (optional in older cached bootstraps). */
		seconds?: number | null;
	}[];
};

export type ActiveSession = {
	session: SessionRow;
	entries: EntryRow[];
	sets: SetRow[];
};

/** The signed-in account. `locale` is the stored choice; null = follow the browser. */
export type MeDto = {
	id: string;
	username: string;
	displayName: string;
	role: "owner" | "member";
	locale: Locale | null;
};

export type Bootstrap = {
	serverTime: number;
	user: MeDto;
	push: { publicKey: string | null };
	settings: GymSettings;
	/** Show/hide switches; a copy cached by an older build has none (all shown). */
	ui?: UiPrefs;
	exercises: ExerciseSummary[];
	routines: RoutineDto[];
	programme: ProgrammeDto | null;
	lastPerformance: Record<string, LastPerformance>;
	/** Session-best e1RMs, last three sessions, oldest first. */
	recentE1rms: Record<string, number[]>;
	bests: Record<string, Bests>;
	/** Per exercise: LP stalls and recent exposures, for offline prescriptions. */
	liftStates: Record<string, LiftState>;
	engine: EngineDto;
	activeSession: ActiveSession | null;
	/** The goal profile; `health` is set for the Health & energy goal. */
	goal: GoalProfile | null;
	health: HealthDto | null;
};

export type ActivityDto = {
	id: string;
	kind: ActivityKind;
	date: string;
	startedAt: number;
	minutes: number;
	intensity: Intensity;
	planItem: string | null;
};

export type HealthQueueItem = QueueItem & {
	done: boolean;
	/** A strength session at the gym: one full-body workout, not A or B. */
	gym?: boolean;
	/** The day it is suggested for, as a date. */
	date: string;
	/**
	 * A session from the run plan (walk-to-run path): its key, run type and the logged run once
	 * done. `held` when her mode pauses running: the item is then a walk of the same minutes.
	 */
	run?: {
		key: string;
		type: RunType;
		runId: string | null;
		held: boolean;
		note: string | null;
	};
};

/** Today and this week for the Health & energy goal (research 05). */
/**
 * "Harder version" for a slot: what it would be (preview) or what she now does (applied, with
 * the planned exercise for the logger). A refusal is plain text for her.
 */
export type HarderDto =
	| {
			ok: true;
			from: string;
			fromTempo: "3-1-1" | "pause" | null;
			to: string;
			toTempo: "3-1-1" | "pause" | null;
			planned: PlannedExercise | null;
	  }
	| { ok: false; message: string };

export type HealthDto = {
	profile: HealthProfile;
	mode: HealthMode;
	/** Her local day, YYYY-MM-DD; Monday = 0. */
	today: string;
	weekday: number;
	weekStart: string;
	targets: Targets;
	/** A light plan, or something hurts: the deadlift at the gym stays with dumbbells. */
	noBarbell: boolean;
	/** Engine reason codes for the week (plan and reshuffle). */
	reasons: string[];
	queue: HealthQueueItem[];
	nextUp: string | null;
	progress: {
		movementMin: number;
		strength: number;
		mobility: number;
		/** Days this week with any logged movement. */
		movedDays: number;
	};
	activities: ActivityDto[];
	checkin: DailyCheckin | null;
	/** Last 28 days, oldest first (the personal baseline, also offline). */
	checkins: DailyCheckin[];
	/** What today's check-in means for Next up; null without a check-in. */
	adjust: DayAdjustment | null;
	/** Today's check-in applied to a run, from the run plan (the same as /run's `dayAdjust`). */
	runDay: DayAdjustment | null;
	flags: WellnessFlag[];
	pattern: EnergyPattern | null;
	/** Seven or more days since she last moved: a "welcome back", and the short version. */
	welcomeBack: boolean;
	/** Ready-made sessions for the open strength and mobility items. */
	sessions: Record<string, { full: SessionPlan; short: SessionPlan }>;
	/**
	 * The walk-to-run path (§3.3): off, "setup" (chosen, run plan not started yet), "active"
	 * (runs in the queue) or "held" (her mode pauses running; those runs are walks for now).
	 */
	runPath: "off" | "setup" | "active" | "held";
	/** Re-screen, light-plan and pregnancy reminders due and not dismissed (§5.3–5.4). */
	reminders: Reminder[];
};

export type CheckinDto = Checkin & { at: number };

export type PlateauDto = {
	exerciseId: string;
	current: number | null;
	slopePctWk: number;
	spanWeeks: number;
	fixes: PlateauFix[];
};

export type PainFlagDto = {
	id: string;
	region: Region;
	level: "red" | "amber";
	createdAt: number;
	expiresAt: number;
};

export type EngineDto = {
	deload: DeloadCheck & {
		/** Recommendation hidden by the user this week. */
		dismissed: boolean;
	};
	plateaus: PlateauDto[];
	/** Readiness check-ins of the last 28 days (personal baseline), oldest first. */
	checkins: CheckinDto[];
	painFlags: PainFlagDto[];
	coach: { enabled: boolean; pendingDrafts: number };
};

export type HistorySession = {
	id: string;
	title: string;
	startedAt: number;
	endedAt: number | null;
	/** How long it took (src/engine/duration.ts); a reply cached before this had none. */
	durationMs?: number;
	sets: number;
	volumeKg: number;
	/** Sets that beat an earlier best. */
	prs: number;
	exercises: {
		exerciseId: string;
		name: string;
		sets: number;
		/** The heaviest set, "82.5 × 8"; null for holds and carries (see `bestSeconds`). */
		top: string | null;
		/** Holds and carries: the longest hold, seconds (optional for older servers). */
		bestSeconds?: number | null;
	}[];
};

export type SessionDetail = {
	session: SessionRow;
	entries: (EntryRow & { name: string; sets: SetRow[] })[];
	prs: { setLogId: string; kind: string; reps: number | null; value: number }[];
	/** What the rules engine decided for next time when this session finished (lifting only). */
	decision: EngineDecisionDto | null;
	/**
	 * The last time the same routine was done, for the comparison; null when it never was, or for
	 * the Health & energy goal. Optional: an older reply may be cached on the phone.
	 */
	previous?: {
		session: { id: string; startedAt: number; endedAt: number; title: string };
		entries: (EntryRow & { name: string; sets: SetRow[] })[];
		/** Either workout was in a planned light week. */
		light: boolean;
	} | null;
};

/** One finished workout with an exercise, for its charts: bests over its working sets. */
export type ExercisePoint = {
	sessionId: string;
	at: number;
	/** The local day it was done (day number). */
	day: number;
	sets: number;
	e1rm: number | null;
	/** Effort was rated (RIR or RPE) on a set the estimate can come from. */
	rated: boolean;
	/** Heaviest set; for bodyweight work the most weight added (0 = none). */
	topKg: number | null;
	/** The most reps in the heaviest set. */
	topReps: number | null;
	volumeKg: number;
	/** The most reps at each weight used (for bodyweight work, weight added); 0 = none. */
	reps: { kg: number; reps: number }[];
	/** Holds and carries: the longest, seconds. */
	seconds: number | null;
	/** Done in a planned light week (ramp-in or deload). */
	light: boolean;
};

export type ExerciseDetail = {
	exercise: ExerciseSummary & {
		instructions: string[];
		/** Picture URLs (start and end position); empty when there are none. */
		images: string[];
		level: string | null;
		source: string;
	};
	sessions: {
		sessionId: string;
		startedAt: number;
		title: string;
		bestE1rm: number | null;
		topKg: number | null;
		volumeKg: number;
		/** Holds and carries: the longest hold this session, seconds. */
		bestSeconds?: number | null;
		sets: {
			setType: SetType;
			weightKg: number | null;
			reps: number | null;
			rpe: number | null;
			rir: number | null;
			e1rmKg: number | null;
			/** Held or carried (timed exercises). */
			seconds?: number | null;
		}[];
	}[];
	/** The best estimated 1RM, weight and volume ever (one of each kind at most). */
	records: {
		kind: string;
		reps: number | null;
		value: number;
		weightKg: number;
		achievedAt: number;
		sessionId: string;
	}[];
	/** Every finished workout with it, oldest first (`sessions` holds the latest few). */
	points?: ExercisePoint[];
	/** Best weight for exactly 1–12 reps, with the day it was done. */
	repBests?: {
		reps: number;
		weightKg: number;
		at: number;
		sessionId: string;
	}[];
	/** There are older workouts than those in `sessions`. */
	more?: boolean;
};

// --- statistics (GET /api/stats) ---

export type StatsTotals = {
	workouts: number;
	/** Working sets: warm-ups never count. */
	sets: number;
	/** Weight × reps over the working sets; holds and carries add none. */
	kg: number;
	minutes: number;
	/** Sets that beat an earlier best; a set that beat several counts once. */
	records: number;
};

export type StatsDay = {
	date: string;
	workouts: { id: string; title: string }[];
	sets: number;
	minutes: number;
	/** Health & energy goal: logged activities and runs. */
	activities?: { kind: StatsKind; minutes: number }[];
};

export type StatsWeek = WeekFacts & {
	/** Monday, YYYY-MM-DD. */
	start: string;
	/** Lifting days in the whole week; `planned` stops at today. */
	plannedWeek: number | null;
	sets: number;
	kg: number;
	minutes: number;
};

export type StatsLift = LiftTrend & {
	exerciseId: string;
	name: string;
};

export type StatsRecord = {
	setId: string;
	sessionId: string;
	exerciseId: string;
	name: string;
	at: number;
	weightKg: number;
	reps: number | null;
	/** Everything this set beat, the headline first. */
	kinds: {
		kind: PrKind;
		reps: number | null;
		value: number;
		previous: number | null;
	}[];
};

type StatsBase = {
	period: Period;
	/** First and last day covered; the same day twice when there is nothing yet. */
	from: string;
	to: string;
	/** Monday of the unfinished week. */
	thisWeek: string;
	/** The first workout ever; null before it. */
	firstDay: string | null;
	streakWeeks: number;
	/** Days with something done, at most the latest 52 weeks of the period. */
	days: StatsDay[];
	insights: Insight[];
};

export type StrengthStats = StatsBase & {
	goal: "strength";
	summary: {
		now: StatsTotals;
		/** The equally long period before, when it holds enough training to compare with. */
		before: (StatsTotals & { from: string; to: string }) | null;
		/** Planned light weeks (ramp-in, deload) in each. */
		lightWeeks: { now: number; before: number };
	};
	weeks: StatsWeek[];
	lifts: StatsLift[];
	/** Per muscle group, the exercises behind its sets, most sets first. */
	muscles: {
		group: Group;
		/** The range the engine keeps weekly targets in. */
		range: [number, number];
		exercises: { exerciseId: string; name: string; sets: number }[];
	}[];
	/** Hard sets by main muscle; null under BALANCE_MIN_SETS. */
	balance: { push: number; pull: number; upper: number; lower: number } | null;
	/** Newest first, at most RECORDS_MAX sets. */
	records: StatsRecord[];
};

export type StatsKind = ActivityKind | "strength" | "mobility" | "run";

/** Health & energy goal: what they have done. No loads, records, comparisons or shortfalls. */
export type HealthStats = StatsBase & {
	goal: "health";
	totals: {
		workouts: number;
		activities: number;
		minutes: number;
		days: number;
	};
	kinds: { kind: StatsKind; count: number; minutes: number }[];
	exercises: { exerciseId: string; name: string; workouts: number }[];
};

export type StatsDto = StrengthStats | HealthStats;

/** GET /api/coach. */
export type CoachStatus = {
	enabled: boolean;
	keyMissing: boolean;
	fixtures: boolean;
	settings: { monthlyCapUsd: number; weeklyReviewAuto: boolean };
	spend: {
		costUsd: number;
		calls: number;
		promptTokens: number;
		cachedTokens: number;
		completionTokens: number;
		/** The user's own cap (never above the global cap). */
		capUsd: number;
		/** All users together have used up the global monthly budget. */
		globalCapReached: boolean;
	};
	conversations: { id: string; title: string; updatedAt: number }[];
	/** Garmin device data reaches the coach's tools (attribution line). */
	garminData: boolean;
};

// --- running (Phase 3) ---------------------------------------------------------------------

export type RunCheckinDto = {
	kind: "after_run" | "next_morning";
	score: number;
	area: PainArea | null;
	limp: boolean;
	swelling: boolean;
	note: string;
	at: number;
};

export type RunDto = {
	id: string;
	source: "manual" | "fit" | "garmin_api";
	startedAt: number;
	tz: string;
	/** Local day number (engine/run/days.ts). */
	day: number;
	title: string;
	plannedKey: string | null;
	distanceM: number | null;
	durationS: number;
	movingS: number | null;
	avgHr: number | null;
	maxHr: number | null;
	/** Steps per minute. */
	avgCadence: number | null;
	rpe: number | null;
	elevationGainM: number | null;
	hasFile: boolean;
	checkins: RunCheckinDto[];
	/** The pain gate from this run's check-ins; null = not checked in. */
	gate?: { gate: Gate; provisional: boolean; codes: string[] } | null;
};

export type RunDetailDto = RunDto & {
	laps: RunLap[];
	series: RunSeries | null;
	notes: string;
	/** Over the +8 % single-run cap against the 30 days before it. */
	spike: { pct: number; by: "time" | "distance" } | null;
};

export type CheckinDue = {
	runId: string;
	kind: "after_run" | "next_morning";
	day: number;
	title: string;
};

export type RunPlanDto = {
	id: string;
	goal: Goal;
	startDate: string;
	raceDate: string | null;
	config: RunPlanConfig;
};

export type RunningDto = {
	plan: RunPlanDto | null;
	tz: string;
	today: number;
	phase: Phase;
	/** Walk-run ladder step (0-based) and its shape. */
	step: number;
	steps: number;
	ladder: readonly (readonly [number, number, number])[];
	stepGreen: number;
	level: Level;
	weeklyMinutes: number;
	buildWeeks: number;
	stepBack: boolean;
	timeline: Timeline | null;
	week: {
		start: number;
		days: { day: number; items: CalendarItem[] }[];
		collisions: Collision[];
		/** Back-to-back easy days are fine once quality work has started. */
		consecutiveOk: boolean;
		runs: PlannedRun[];
		dropped: PlannedRun[];
		total: number;
	} | null;
	todayRun: PlannedRun | null;
	nextRun: PlannedRun | null;
	/**
	 * Health & energy: today's daily check-in applied to a run (a low day or a head cold: an easy,
	 * shorter run, a walk of the same minutes or rest; a fever: rest). Null otherwise.
	 */
	dayAdjust: DayAdjustment | null;
	gate: {
		state: Gate | null;
		/** The last check-in's gate is still waiting for the morning check. */
		provisional: boolean;
		blockedUntil: number | null;
		physio: boolean;
		painFlag: "red" | "amber" | null;
		cadenceCue: boolean;
	};
	checkinsDue: CheckinDue[];
	recent: RunDto[];
	load: {
		start: number;
		runMinutes: number;
		runKm: number;
		legSets: number;
		sets: number;
	}[];
	log: LogEntry[];
	strength: {
		coverage: Record<Exposure, boolean>;
		missing: number;
		/** An open runner-strength draft. */
		draftId: string | null;
	} | null;
	easyHr: [number, number] | null;
	hrMaxSource: "setting" | "observed" | null;
	pace: number | null;
	garmin: { connected: boolean; attribution: boolean };
};

export type GarminDto = {
	status: {
		configured: boolean;
		lastAttemptAt: number | null;
		lastSuccessAt: number | null;
		lastError: string | null;
		activities: number;
		metrics: number;
		verified: boolean;
	};
	health: {
		kind: string;
		latest: { date: string; value: number } | null;
		series: { date: string; value: number }[];
	}[];
};

// --- "How your plan adapts" (src/server/adapt.ts) -------------------------------------------

/** One exercise: what this session did and what the rules engine set for next time. */
export type ExerciseDecision = {
	exerciseId: string;
	/**
	 * The heaviest completed working set, and how many working sets were done. A hold or carry
	 * has `seconds` (its shortest hold) and no kg or reps.
	 */
	did: {
		kg: number | null;
		reps: number | null;
		sets: number;
		seconds?: number | null;
	};
	/**
	 * Next time's prescription: top load, first-set reps, sets, and why. A hold or carry
	 * (mode "timed") has `seconds` per set and no kg or reps.
	 */
	next: {
		mode: Progression | "timed";
		kg: number | null;
		reps: number | null;
		sets: number;
		reason: Reason;
		seconds?: number | null;
	};
};

/** The rules engine's checks right after a session finished. */
export type EngineChecks = {
	/** The programme week the next session belongs to; null without a programme. */
	week: number | null;
	weeks: number | null;
	phase: "ramp_in" | "build" | "deload" | null;
	reactiveDeload: boolean;
	/** Comeback ramp-in: the ramp week the next session is in, of how many. */
	ramp: { week: number; of: number } | null;
	deload: {
		recommend: boolean;
		agreeing: number;
		/** How many signals there are (agreeing is out of these; it takes 2). */
		of: number;
		/** Signals agreed, but the user dismissed the suggestion in the last week. */
		dismissed: boolean;
		signals: DeloadCheck["signals"][number]["code"][];
		blockedBy: DeloadCheck["blockedBy"];
	};
	/** Lifts the plateau check flagged (exercise ids). */
	plateaus: string[];
	/** This session's readiness check-in against the personal baseline; null when skipped. */
	readiness: "low" | "normal" | null;
};

export type EngineDecision = {
	exercises: ExerciseDecision[];
	checks: EngineChecks;
};

export type EngineDecisionDto = EngineDecision & {
	sessionId: string;
	title: string;
	finishedAt: number;
	/** Exercise names by id (custom exercises included). */
	names: Record<string, string>;
	/** False: worked out now for the latest session (it finished before the log existed). */
	recorded: boolean;
	/**
	 * Sets of the session were edited after it finished. For the latest session the decision is
	 * then worked out again from the edited sets (`recorded` false); for an older one it is the
	 * logged snapshot, which the edits don't change.
	 */
	edited: boolean;
};

export type AdaptDto = {
	goal: "strength" | "health";
	rules: {
		/** The latest finished lifting session's decision; null before the first one. */
		last: EngineDecisionDto | null;
	};
	/** Health & energy: the week re-plans on every read, from these inputs. */
	health: {
		lastSessionAt: number | null;
		lastCheckinDate: string | null;
		lastActivityAt: number | null;
	} | null;
	ai: {
		enabled: boolean;
		keyMissing: boolean;
		/** The weekly review reads lifting numbers: not part of the Health & energy goal. */
		reviewAvailable: boolean;
		weeklyReviewAuto: boolean;
		/** The next automatic review (Monday 06:00 in her time zone, for the week before); due = runs within the hour. */
		nextReview: { at: number; due: boolean } | null;
		tz: string;
		/** The latest model call (any task); null = the AI has never run for this account. */
		lastCall: {
			at: number;
			task: string;
			/** "running": reserved and not settled yet (a call in flight). */
			state: "ok" | "running" | "failed";
		} | null;
		lastReview: {
			at: number;
			trigger: "manual" | "scheduled";
			narrative: boolean;
		} | null;
		spend: {
			costUsd: number;
			capUsd: number;
			calls: number;
			globalCapReached: boolean;
		};
		pendingDrafts: number;
	};
};
