// Bodyweight work on the server: a set synced with no weight is bodyweight alone (accepted, no
// e1RM, no record), weight added reads "+10", and the history list, CSV export and the coach's
// context say "BW" / "bodyweight" instead of "– kg" or "0 kg".
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { db } from "#/db/index.ts";
import type {
	ExerciseDetail,
	HistorySession,
	SessionDetail,
} from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import { loadCoachData, runTool } from "./coach/tools.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";

const DAY = 86_400_000;
const HLR = "Hanging_Leg_Raise";
const DIPS = "Dips_-_Triceps_Version";

async function call<T>(
	user: RequestUser,
	method: string,
	path: string,
	body?: unknown,
): Promise<{ status: number; data: T; text: string }> {
	const res = await handleApi(
		new Request(`${ORIGIN}${path}`, {
			method,
			headers: headersFor(
				user,
				body === undefined ? {} : { "content-type": "application/json" },
			),
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	const text = await res.text();
	let data = null as T;
	try {
		data = JSON.parse(text) as T;
	} catch {}
	return { status: res.status, data, text };
}

/** Hanging leg raises at bodyweight (10, then 12 at RIR 4), then dips with 10 kg added 2×8. */
function workoutOps(at: number) {
	const session = randomUUID();
	const hlr = randomUUID();
	const dips = randomUUID();
	const entry = (id: string, exerciseId: string, position: number) => ({
		opId: randomUUID(),
		kind: "entry",
		row: {
			id,
			sessionId: session,
			exerciseId,
			position,
			supersetGroup: null,
			restSeconds: 60,
			notes: "",
			replacedExerciseId: null,
			targetSets: 2,
			targetRepMin: 8,
			targetRepMax: 15,
			targetRir: 4,
			targetLoadKg: null,
			updatedAt: at,
			deletedAt: null,
		},
	});
	const set = (
		entryId: string,
		exerciseId: string,
		i: number,
		v: { weightKg: number | null; reps: number; rir: number | null },
	) => ({
		opId: randomUUID(),
		kind: "set",
		row: {
			id: randomUUID(),
			sessionId: session,
			sessionExerciseId: entryId,
			exerciseId,
			position: i,
			setType: "working",
			rpe: null,
			completedAt: at + i * 60_000,
			notes: "",
			targetReps: 15,
			targetWeightKg: null,
			targetRir: 4,
			updatedAt: at,
			deletedAt: null,
			...v,
		},
	});
	const ops: unknown[] = [
		{
			opId: randomUUID(),
			kind: "session",
			row: {
				id: session,
				routineId: null,
				programmeId: null,
				title: "Core",
				startedAt: at,
				endedAt: at + 3_600_000,
				tz: "Europe/Stockholm",
				notes: "",
				sessionRpe: null,
				updatedAt: at,
				deletedAt: null,
			},
		},
		entry(hlr, HLR, 0),
		entry(dips, DIPS, 1),
		set(hlr, HLR, 0, { weightKg: null, reps: 10, rir: null }),
		set(hlr, HLR, 1, { weightKg: null, reps: 12, rir: 4 }),
		set(dips, DIPS, 0, { weightKg: 10, reps: 8, rir: 2 }),
		set(dips, DIPS, 1, { weightKg: 10, reps: 8, rir: 2 }),
	];
	return { session, ops };
}

let u: RequestUser;
let session: string;

beforeAll(async () => {
	await ensureExercises(db);
	u = createTestUser();
	const w = workoutOps(Date.now() - DAY);
	session = w.session;
	const res = await call(u, "POST", "/api/sync", { userId: u.id, ops: w.ops });
	expect(res.status).toBe(200);
});

describe("bodyweight sets on the server", () => {
	test("a set with no weight is stored as bodyweight alone: no e1RM, no record", async () => {
		const { data } = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${session}`,
		);
		const hlr = data.entries.find((e) => e.exerciseId === HLR);
		expect(hlr?.sets.map((s) => [s.weightKg, s.reps])).toEqual([
			[null, 10],
			[null, 12],
		]);
		const page = await call<ExerciseDetail>(u, "GET", `/api/exercises/${HLR}`);
		expect(page.data.exercise.loadType).toBe("bodyweight");
		expect(page.data.records).toEqual([]);
		expect(page.data.sessions[0].bestE1rm).toBeNull();
		expect(page.data.sessions[0].sets.map((x) => x.e1rmKg)).toEqual([
			null,
			null,
		]);
	});

	test("history list: BW × most reps, +kg for weight added", async () => {
		const { data } = await call<HistorySession[]>(u, "GET", "/api/sessions");
		const s = data.find((x) => x.id === session);
		expect(s?.exercises.find((e) => e.exerciseId === HLR)?.top).toBe("BW × 12");
		expect(s?.exercises.find((e) => e.exerciseId === DIPS)?.top).toBe(
			"+10 × 8",
		);
		// Volume counts the weight added only.
		expect(s?.volumeKg).toBe(10 * 8 * 2);
	});

	test("CSV export: weight_kg is the weight added, load says BW", async () => {
		const { text } = await call<null>(u, "GET", "/api/export?format=csv");
		const [head, ...lines] = text.trim().split("\r\n");
		const cols = head.split(",");
		expect(cols.at(-1)).toBe("load");
		const at = (line: string, col: string) =>
			line.split(",")[cols.indexOf(col)];
		const hlr = lines.filter((l) => at(l, "exercise_id") === HLR);
		expect(hlr.map((l) => [at(l, "weight_kg"), at(l, "load")])).toEqual([
			["", "BW"],
			["", "BW"],
		]);
		const dips = lines.filter((l) => at(l, "exercise_id") === DIPS);
		expect(dips.map((l) => [at(l, "weight_kg"), at(l, "load")])).toEqual([
			["10", "BW +10 kg"],
			["10", "BW +10 kg"],
		]);
	});

	test("coach history: bodyweight, never – kg or 0 kg", () =>
		asUser(u, () => {
			const data = loadCoachData(Date.now());
			const out = runTool("get_training_history", "{}", {
				data,
				conversationId: null,
			}) as {
				weeks: {
					workingSets: number;
					exercises: { topSet?: string; bestE1rmKg?: number | null }[];
				}[];
			};
			const week = out.weeks.find((w) => w.workingSets > 0);
			const tops = week?.exercises.map((e) => e.topSet);
			expect(tops).toContain("bodyweight × 12 @RIR 4");
			expect(tops).toContain("bodyweight +10 kg × 8 @RIR 2");
		}));
});
