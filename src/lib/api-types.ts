// Response shapes shared by the server (src/server/*) and the app.
import type { Bests } from "#/engine/records.ts";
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
	activeSession: ActiveSession | null;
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
