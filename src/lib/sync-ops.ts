// The write protocol between the phone and the server. Workout data is written on the phone
// first (IndexedDB outbox, src/lib/outbox.ts) and sent here as whole-row upserts. Ids are made
// on the phone, so a retried op is harmless; `updatedAt` (phone clock) decides
// last-writer-wins; deletes are upserts with `deletedAt` set.
import { z } from "zod";
import { EFFORTS } from "#/engine/health/profile.ts";

// zod probes `new Function` for compiled validators when a schema is built. The page's CSP has
// no 'unsafe-eval', so in the browser that probe is a CSP violation on every load. This is the
// app's only zod module on the client: turn the compiler off before the first schema.
z.config({ jitless: true });

export const SET_TYPES = [
	"warmup",
	"working",
	"drop",
	"amrap",
	"failure",
] as const;
export type SetType = (typeof SET_TYPES)[number];

const id = z.string().min(1).max(64);
const ms = z.number().int().min(0).max(8_640_000_000_000);
const kg = z.number().min(0).max(1000);
const text = (max: number) => z.string().max(max);
const score15 = z.number().int().min(1).max(5);
const score03 = z.number().int().min(0).max(3);

export const sessionRow = z.object({
	id,
	routineId: id.nullable(),
	programmeId: id.nullable(),
	title: text(120),
	startedAt: ms,
	endedAt: ms.nullable(),
	tz: text(64),
	notes: text(4000),
	sessionRpe: z.number().min(0).max(10).nullable(),
	// Phase 2. Optional so an older cached app version can still sync; a missing field
	// leaves the stored value alone.
	readinessSleep: score15.nullable().optional(),
	readinessSoreness: score15.nullable().optional(),
	readinessStress: score15.nullable().optional(),
	muscleFeedback: z
		.record(
			z.string().max(20),
			z.object({ soreness: score03.optional(), pump: score03.optional() }),
		)
		.nullable()
		.optional(),
	// Health & energy (research 05): the week-queue item, `<week start>:<item id>`.
	planItem: text(40).nullable().optional(),
	updatedAt: ms,
	deletedAt: ms.nullable(),
	// With `deletedAt`: the app let go of an old workout nobody had begun. The server refuses it
	// when somebody had, and undoes it when that arrives later.
	autoDiscarded: z.boolean().nullable().optional(),
});

export const entryRow = z.object({
	id,
	sessionId: id,
	exerciseId: id,
	position: z.number().int().min(0).max(1000),
	supersetGroup: text(8).nullable(),
	restSeconds: z.number().int().min(0).max(3600),
	notes: text(2000),
	replacedExerciseId: id.nullable(),
	targetSets: z.number().int().min(0).max(50).nullable(),
	targetRepMin: z.number().int().min(0).max(1000).nullable(),
	targetRepMax: z.number().int().min(0).max(1000).nullable(),
	targetRir: z.number().min(0).max(10).nullable(),
	targetLoadKg: kg.nullable(),
	progression: text(16).nullable().optional(),
	targetReason: text(200).nullable().optional(),
	// Health & energy: ladder slot and the per-exercise effort chip.
	slot: text(24).nullable().optional(),
	effort: z.enum(EFFORTS).nullable().optional(),
	// Warm-ups follow the first working weight; false once removed by hand (src/lib/workout.ts).
	// Optional for older cached app versions.
	warmup: z.boolean().nullable().optional(),
	updatedAt: ms,
	deletedAt: ms.nullable(),
});

export const setRow = z
	.object({
		id,
		sessionId: id,
		sessionExerciseId: id,
		exerciseId: id,
		position: z.number().int().min(0).max(1000),
		setType: z.enum(SET_TYPES),
		weightKg: kg.nullable(),
		reps: z.number().int().min(0).max(1000).nullable(),
		// The logger's scales: RPE 6–10 and RIR 0–5 (src/components/workout/set-menu.tsx).
		rpe: z.number().min(6).max(10).nullable(),
		rir: z.number().min(0).max(5).nullable(),
		completedAt: ms.nullable(),
		notes: text(2000),
		targetReps: z.number().int().min(0).max(1000).nullable(),
		targetWeightKg: kg.nullable(),
		targetRir: z.number().min(0).max(10).nullable(),
		// Health & energy: band used, and seconds for holds and carries.
		band: text(24).nullable().optional(),
		seconds: z.number().int().min(0).max(36_000).nullable().optional(),
		targetSeconds: z.number().int().min(0).max(36_000).nullable().optional(),
		// Where the ghost weight came from (src/lib/workout.ts GhostSource): "engine", "last",
		// "previous", "lightest" or "estimate:<exercise id>". Optional for older cached app versions.
		targetSource: text(80).nullable().optional(),
		updatedAt: ms,
		deletedAt: ms.nullable(),
	})
	.refine((r) => r.rpe == null || r.rir == null, {
		message: "rpe and rir on one set",
	});

export type SessionRow = z.infer<typeof sessionRow>;
export type EntryRow = z.infer<typeof entryRow>;
export type SetRow = z.infer<typeof setRow>;

/** Something was logged or typed in this set, ticked as done or not. */
export const begunSet = (
	x: Pick<
		SetRow,
		"completedAt" | "reps" | "weightKg" | "seconds" | "rpe" | "rir" | "notes"
	>,
) =>
	x.completedAt != null ||
	x.reps != null ||
	x.weightKg != null ||
	x.seconds != null ||
	x.rpe != null ||
	x.rir != null ||
	x.notes.trim() !== "";

/** The exercise was rated or has a note. */
export const begunEntry = (e: Pick<EntryRow, "notes" | "effort">) =>
	e.notes.trim() !== "" || e.effort != null;

/** A workout somebody did something in: finished it, logged or typed in a set, or wrote a note. */
export const begunWorkout = (s: {
	session: Pick<SessionRow, "endedAt" | "notes">;
	entries: readonly Pick<EntryRow, "notes" | "effort">[];
	sets: readonly Parameters<typeof begunSet>[0][];
}) =>
	s.session.endedAt != null ||
	s.session.notes.trim() !== "" ||
	s.entries.some(begunEntry) ||
	s.sets.some(begunSet);

export const syncOp = z.discriminatedUnion("kind", [
	z.object({ opId: id, kind: z.literal("session"), row: sessionRow }),
	z.object({ opId: id, kind: z.literal("entry"), row: entryRow }),
	z.object({ opId: id, kind: z.literal("set"), row: setRow }),
]);
export type SyncOp = z.infer<typeof syncOp>;
export type OpKind = SyncOp["kind"];

export const SYNC_BATCH_MAX = 200;
export const syncRequest = z.object({
	ops: z.array(z.unknown()).max(SYNC_BATCH_MAX),
	/** The account that queued the ops; refused if another account is signed in. */
	userId: z.string().min(1).max(64),
});

/**
 * ok: stored, or stale and ignored (a newer version was already stored).
 * rejected: can never be applied (invalid, or its parent is unknown); the phone keeps it aside.
 * retry: the server failed; the phone sends it again later.
 */
export type OpResult =
	/** `stale`: not applied, the server's copy is newer or was deleted (it wins). */
	| { opId: string; status: "ok"; stale?: true }
	| { opId: string; status: "rejected"; error: string }
	| { opId: string; status: "retry" };

export type SyncResponse = { results: OpResult[] };
