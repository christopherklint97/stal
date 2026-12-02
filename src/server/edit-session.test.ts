// Editing a finished workout from history: weight, reps and effort go through the same sync
// upsert as logging, the stored e1RM and records follow, and the next-time decision for the
// latest workout is worked out again from the edited sets. Nobody can edit someone else's.
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { personalRecords, setLogs } from "#/db/schema/index.ts";
import type { Bootstrap, SessionDetail } from "#/lib/api-types.ts";
import type { SetRow } from "#/lib/sync-ops.ts";
import { asUser, createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

async function call<T>(
	user: RequestUser,
	method: string,
	path: string,
	body?: unknown,
): Promise<{ status: number; data: T }> {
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
	return {
		status: res.status,
		data: (await res.json().catch(() => null)) as T,
	};
}

const sync = (user: RequestUser, ops: unknown[]) =>
	call<{ results: { status: string }[] }>(user, "POST", "/api/sync", {
		userId: user.id,
		ops,
	});

/** A finished bench workout: 3 × 8 at `kg`, unrated. */
function benchOps(at: number, kg: number) {
	const session = randomUUID();
	const entry = randomUUID();
	const sets: SetRow[] = [0, 1, 2].map((i) => ({
		id: randomUUID(),
		sessionId: session,
		sessionExerciseId: entry,
		exerciseId: BENCH,
		position: i,
		setType: "working",
		weightKg: kg,
		reps: 8,
		rpe: null,
		rir: null,
		completedAt: at + i * 60_000,
		notes: "",
		targetReps: 8,
		targetWeightKg: kg,
		targetRir: 2,
		updatedAt: at + HOUR,
		deletedAt: null,
	}));
	const ops: unknown[] = [
		{
			opId: randomUUID(),
			kind: "session",
			row: {
				id: session,
				routineId: null,
				programmeId: null,
				title: "Bench day",
				startedAt: at,
				endedAt: at + HOUR,
				tz: "Europe/Stockholm",
				notes: "",
				sessionRpe: null,
				updatedAt: at + HOUR,
				deletedAt: null,
			},
		},
		{
			opId: randomUUID(),
			kind: "entry",
			row: {
				id: entry,
				sessionId: session,
				exerciseId: BENCH,
				position: 0,
				supersetGroup: null,
				restSeconds: 150,
				notes: "",
				replacedExerciseId: null,
				targetSets: 3,
				targetRepMin: 6,
				targetRepMax: 8,
				targetRir: 2,
				targetLoadKg: null,
				updatedAt: at,
				deletedAt: null,
			},
		},
		...sets.map((row) => ({ opId: randomUUID(), kind: "set", row })),
	];
	return { session, sets, ops, endedAt: at + HOUR };
}

const editOp = (row: SetRow, patch: Partial<SetRow>, at: number) => ({
	opId: randomUUID(),
	kind: "set",
	row: { ...row, ...patch, updatedAt: at },
});

const stored = (user: RequestUser, id: string) =>
	asUser(user, () => db.select().from(setLogs).where(eq(setLogs.id, id)).get());

beforeAll(async () => {
	await ensureExercises(db);
});

describe("editing a finished workout", () => {
	test("weight, reps and effort update the stored e1RM, the records and next time", async () => {
		const u = createTestUser();
		// An earlier workout first: a user's first workout only sets the record baseline.
		await sync(u, benchOps(Date.now() - 4 * DAY, 80).ops);
		const w = benchOps(Date.now() - DAY, 80);
		await sync(u, w.ops);
		const before = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${w.session}`,
		);
		expect(before.data.decision?.recorded).toBe(true);
		expect(before.data.decision?.edited).toBe(false);
		const nextBefore = before.data.decision?.exercises[0].next.kg ?? 0;
		expect(stored(u, w.sets[0].id)?.e1rmKg).toBe(101.3);
		expect(before.data.prs).toEqual([]);

		// From history the next day: the first set was really 90 × 8 at RIR 1.
		const edited = Date.now();
		const res = await sync(u, [
			editOp(w.sets[0], { weightKg: 90, rir: 1 }, edited),
		]);
		expect(res.data.results.map((r) => r.status)).toEqual(["ok"]);
		// 90 × (1 + (8 + 1)/30) = 117
		expect(stored(u, w.sets[0].id)?.e1rmKg).toBe(117);
		const prs = asUser(u, () =>
			db
				.select()
				.from(personalRecords)
				.where(eq(personalRecords.userId, u.id))
				.all(),
		);
		expect(
			prs.some((p) => p.setLogId === w.sets[0].id && p.kind === "e1rm"),
		).toBe(true);

		const after = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${w.session}`,
		);
		const d = after.data.decision;
		// Worked out again from the edited sets; the log itself is left as it was.
		expect(d?.edited).toBe(true);
		expect(d?.recorded).toBe(false);
		expect(d?.exercises[0].did.kg).toBe(90);
		expect(d?.exercises[0].next.kg).toBeGreaterThan(nextBefore);
		expect(after.data.prs.map((p) => p.setLogId)).toContain(w.sets[0].id);

		// /adapt shows the same, and Today's engine state has the edit.
		const adapt = await call<{ rules: { last: typeof d } }>(
			u,
			"GET",
			"/api/adapt",
		);
		expect(adapt.data.rules.last?.exercises[0].next.kg).toBe(
			d?.exercises[0].next.kg,
		);
		const boot = await call<Bootstrap>(u, "GET", "/api/bootstrap");
		const last = boot.data.liftStates?.[BENCH]?.exposures.at(-1);
		expect(last?.sets[0]).toMatchObject({ kg: 90, rir: 1 });
	});

	test("an older workout edited later keeps its logged snapshot, flagged", async () => {
		const u = createTestUser();
		const old = benchOps(Date.now() - 3 * DAY, 70);
		await sync(u, old.ops);
		const snapshot = (
			await call<SessionDetail>(u, "GET", `/api/sessions/${old.session}`)
		).data.decision;
		const newer = benchOps(Date.now() - DAY, 72.5);
		await sync(u, newer.ops);
		await sync(u, [editOp(old.sets[0], { reps: 6 }, Date.now())]);
		const d = (
			await call<SessionDetail>(u, "GET", `/api/sessions/${old.session}`)
		).data.decision;
		// Not the latest workout: what was decided then, marked as edited since.
		expect(d?.recorded).toBe(true);
		expect(d?.edited).toBe(true);
		expect(d?.exercises).toEqual(snapshot?.exercises ?? []);
		// The latest workout's decision is untouched by an edit elsewhere.
		const latest = (
			await call<SessionDetail>(u, "GET", `/api/sessions/${newer.session}`)
		).data.decision;
		expect(latest?.edited).toBe(false);
	});

	test("someone else's workout can't be edited or read", async () => {
		const owner = createTestUser();
		const other = createTestUser();
		const w = benchOps(Date.now() - DAY, 80);
		await sync(owner, w.ops);
		const res = await sync(other, [
			editOp(w.sets[0], { weightKg: 200, rir: 0 }, Date.now()),
		]);
		expect(res.data.results[0].status).toBe("rejected");
		expect(stored(owner, w.sets[0].id)).toMatchObject({
			weightKg: 80,
			rir: null,
			userId: owner.id,
		});
		const peek = await call(other, "GET", `/api/sessions/${w.session}`);
		expect(peek.status).toBe(404);
	});
});
