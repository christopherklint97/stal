// Response shapes shared by the server (src/server/*) and the app.
import type { DeloadCheck } from "#/engine/fatigue.ts";
import type { PlateauFix } from "#/engine/plateau.ts";
import type { LiftState } from "#/engine/progression.ts";
import type { Checkin } from "#/engine/readiness.ts";
import type { Bests } from "#/engine/records.ts";
import type { Region } from "#/engine/red-flags.ts";
import type { GymSettings, LoadType } from "#/engine/settings.ts";
import type { EntryRow, SessionRow, SetRow, SetType } from "./sync-ops.ts";

export type ExerciseSummary = {
	id: string;
	name: string;
	category: string;
	equipment: string | null;
	loadType: LoadType;
	mechanic: string | null;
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
	})[];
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
	}[];
};

export type ActiveSession = {
	session: SessionRow;
	entries: EntryRow[];
	sets: SetRow[];
};

export type Bootstrap = {
	serverTime: number;
	push: { publicKey: string | null };
	settings: GymSettings;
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
	sets: number;
	volumeKg: number;
	prs: number;
	exercises: {
		exerciseId: string;
		name: string;
		sets: number;
		top: string | null;
	}[];
};

export type SessionDetail = {
	session: SessionRow;
	entries: (EntryRow & { name: string; sets: SetRow[] })[];
	prs: { setLogId: string; kind: string; reps: number | null; value: number }[];
};

export type ExerciseDetail = {
	exercise: ExerciseSummary & {
		instructions: string[];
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
		sets: {
			setType: SetType;
			weightKg: number | null;
			reps: number | null;
			rpe: number | null;
			rir: number | null;
			e1rmKg: number | null;
		}[];
	}[];
	records: {
		kind: string;
		reps: number | null;
		value: number;
		weightKg: number;
		achievedAt: number;
		sessionId: string;
	}[];
};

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
		capUsd: number;
	};
	conversations: { id: string; title: string; updatedAt: number }[];
};
