// Holds and carries on every server screen: the history list, the finished workout and its
// "What changed for next time", the exercise page, the CSV export and the coach's context read
// seconds, never kg × reps, and ignore an RIR stored on a timed set.
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { db } from "#/db/index.ts";
import { reasonText } from "#/engine/progression.ts";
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
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";
const PLANK = "Plank";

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

/**
 * A finished workout: bench 3×8 at 80 kg (RIR 2), then a plank held 25, 30 and 35 s. The
 * plank's first set carries a stored RIR 1, as rated before timed sets lost the rating.
 */
function workoutOps(at: number) {
	const session = randomUUID();
	const bench = randomUUID();
	const plank = randomUUID();
	const entry = (id: string, exerciseId: string, position: number) => ({
		opId: randomUUID(),
		kind: "entry",
		row: {
			id,
			sessionId: session,
			exerciseId,
			position,
			supersetGroup: null,
			restSeconds: 90,
			notes: "",
			replacedExerciseId: null,
			targetSets: 3,
			targetRepMin: exerciseId === PLANK ? null : 6,
			targetRepMax: exerciseId === PLANK ? null : 8,
			targetRir: exerciseId === PLANK ? null : 2,
			targetLoadKg: null,
			updatedAt: at,
			deletedAt: null,
		},
	});
	const set = (
		entryId: string,
		exerciseId: string,
		i: number,
		v: { weightKg: number | null; reps: number | null; rir: number | null } & {
			seconds?: number;
		},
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
			targetReps: v.reps,
			targetWeightKg: v.weightKg,
			targetRir: v.rir == null ? null : 2,
			updatedAt: at,
			deletedAt: null,
			...v,
			...(v.seconds != null ? { targetSeconds: 25 } : {}),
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
				title: "Upper",
				startedAt: at,
				endedAt: at + 3_600_000,
				tz: "Europe/Stockholm",
				notes: "",
				sessionRpe: null,
				updatedAt: at,
				deletedAt: null,
			},
		},
		entry(bench, BENCH, 0),
		entry(plank, PLANK, 1),
	];
	for (let i = 0; i < 3; i++)
		ops.push(set(bench, BENCH, i, { weightKg: 80, reps: 8, rir: 2 }));
	for (const [i, seconds] of [25, 30, 35].entries())
		ops.push(
			set(plank, PLANK, i, {
				weightKg: null,
				reps: null,
				rir: i === 0 ? 1 : null,
				seconds,
			}),
		);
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

describe("timed sets on the server screens", () => {
	test("history list: best hold in seconds, volume from the lifts only", async () => {
		const { data } = await call<HistorySession[]>(u, "GET", "/api/sessions");
		const s = data.find((x) => x.id === session);
		expect(s?.sets).toBe(6);
		expect(s?.volumeKg).toBe(80 * 8 * 3);
		const plank = s?.exercises.find((e) => e.exerciseId === PLANK);
		expect(plank?.top).toBeNull();
		expect(plank?.bestSeconds).toBe(35);
		const bench = s?.exercises.find((e) => e.exerciseId === BENCH);
		expect(bench?.top).toBe("80 × 8");
		expect(bench?.bestSeconds).toBeUndefined();
	});

	test("next time: the plank goes 25 s → 30 s, the stored RIR changes nothing", async () => {
		const { data } = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${session}`,
		);
		const plank = data.decision?.exercises.find((e) => e.exerciseId === PLANK);
		expect(plank?.did).toEqual({
			kg: null,
			reps: null,
			sets: 3,
			seconds: 25,
		});
		expect(plank?.next.mode).toBe("timed");
		expect(plank?.next.seconds).toBe(30);
		expect(plank?.next.kg).toBeNull();
		expect(plank?.next.reps).toBeNull();
		expect(plank?.next.reason).toEqual({
			code: "timed",
			seconds: 30,
			shortest: 25,
		});
		if (plank)
			expect(reasonText(plank.next.reason)).toBe(
				"30 s: 5 s more than your shortest last time (25 s)",
			);
		// The bench decision is the lifting one, unaffected by the plank.
		const bench = data.decision?.exercises.find((e) => e.exerciseId === BENCH);
		expect(bench?.did).toEqual({ kg: 80, reps: 8, sets: 3 });
	});

	test("exercise page: holds in seconds, no kg, e1RM or effort", async () => {
		const { data } = await call<ExerciseDetail>(
			u,
			"GET",
			`/api/exercises/${PLANK}`,
		);
		expect(data.exercise.timed).toBe(true);
		const s = data.sessions[0];
		expect(s.bestSeconds).toBe(35);
		expect(s.bestE1rm).toBeNull();
		expect(s.volumeKg).toBe(0);
		expect(s.sets.map((x) => x.seconds)).toEqual([25, 30, 35]);
		expect(s.sets.every((x) => x.rir == null && x.weightKg == null)).toBe(true);
		expect(data.records).toEqual([]);
	});

	test("CSV export: seconds columns, no RIR on the plank", async () => {
		const { text } = await call<null>(u, "GET", "/api/export?format=csv");
		const [head, ...lines] = text.trim().split("\r\n");
		const cols = head.split(",");
		expect(cols.slice(-3, -1)).toEqual(["seconds", "target_seconds"]);
		const at = (line: string, col: string) =>
			line.split(",")[cols.indexOf(col)];
		const planks = lines.filter((l) => at(l, "exercise_id") === PLANK);
		expect(planks.map((l) => at(l, "seconds"))).toEqual(["25", "30", "35"]);
		expect(planks.every((l) => at(l, "rir") === "")).toBe(true);
		const benches = lines.filter((l) => at(l, "exercise_id") === BENCH);
		expect(benches.every((l) => at(l, "rir") === "2")).toBe(true);
	});

	test("coach history: holds in seconds, never kg × reps or RIR; tonnage from lifts", () =>
		asUser(u, () => {
			const data = loadCoachData(Date.now());
			const out = runTool("get_training_history", "{}", {
				data,
				conversationId: null,
			}) as {
				weeks: {
					tonnageKg: number;
					workingSets: number;
					exercises: Record<string, unknown>[];
				}[];
			};
			const week = out.weeks.find((w) => w.workingSets > 0);
			expect(week?.tonnageKg).toBe(1920);
			const plank = week?.exercises.find((e) => e.timed === true);
			expect(plank).toEqual({
				exercise: expect.any(String),
				sets: 3,
				timed: true,
				holds: ["25 s", "30 s", "35 s"],
				longestHold: "35 s",
			});
			const text = JSON.stringify(plank);
			expect(text).not.toContain("kg");
			expect(text).not.toContain("RIR");
		}));
});
