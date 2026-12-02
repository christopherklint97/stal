// "How your plan adapts": the engine decision log written on session finish, the status
// endpoint per user, the weekly review's next run time and the never-run state.
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { aiCalls, engineDecisions } from "#/db/schema/index.ts";
import type { AdaptDto, SessionDetail } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import { nextWeeklyReview } from "./adapt.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";

const DAY = 86_400_000;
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

/** A bench session of 3×8 at `kg` (RIR 2), finished unless `open`. */
function benchOps(at: number, kg: number, opts: { open?: boolean } = {}) {
	const session = randomUUID();
	const entry = randomUUID();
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
				endedAt: opts.open ? null : at + 3_600_000,
				tz: "Europe/Stockholm",
				notes: "",
				sessionRpe: null,
				updatedAt: at,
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
	];
	for (let i = 0; i < 3; i++)
		ops.push({
			opId: randomUUID(),
			kind: "set",
			row: {
				id: randomUUID(),
				sessionId: session,
				sessionExerciseId: entry,
				exerciseId: BENCH,
				position: i,
				setType: "working",
				weightKg: kg,
				reps: 8,
				rpe: null,
				rir: 2,
				completedAt: at + i * 60_000,
				notes: "",
				targetReps: 8,
				targetWeightKg: kg,
				targetRir: 2,
				updatedAt: at,
				deletedAt: null,
			},
		});
	return { session, ops };
}

const sync = (user: RequestUser, ops: unknown[]) =>
	call(user, "POST", "/api/sync", { userId: user.id, ops });

const decisionRows = (user: RequestUser) =>
	asUser(user, () =>
		db
			.select()
			.from(engineDecisions)
			.where(eq(engineDecisions.userId, user.id))
			.all(),
	);

beforeAll(async () => {
	await ensureExercises(db);
});

describe("engine decision log", () => {
	test("written once when a session finishes, with next time's load and the reason", async () => {
		const u = createTestUser();
		const at = Date.now() - 2 * DAY;
		const open = benchOps(at, 80, { open: true });
		await sync(u, open.ops);
		expect(decisionRows(u)).toHaveLength(0);

		// The finish: the same session row, now with an end time.
		const finish = structuredClone(open.ops[0]) as {
			opId: string;
			row: { endedAt: number; updatedAt: number };
		};
		finish.opId = randomUUID();
		finish.row.endedAt = at + 3_600_000;
		finish.row.updatedAt = at + 3_600_000;
		await sync(u, [finish]);
		const rows = decisionRows(u);
		expect(rows).toHaveLength(1);
		expect(rows[0].sessionId).toBe(open.session);
		expect(rows[0].finishedAt).toBe(at + 3_600_000);

		// Re-sent (a retried queue) and edited later: still one entry, unchanged.
		await sync(u, [finish]);
		const later = structuredClone(finish);
		later.opId = randomUUID();
		later.row.updatedAt += 60_000;
		await sync(u, [later]);
		const again = decisionRows(u);
		expect(again).toHaveLength(1);
		expect(again[0].id).toBe(rows[0].id);

		const detail = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${open.session}`,
		);
		const d = detail.data.decision;
		expect(d?.recorded).toBe(true);
		expect(d?.exercises).toHaveLength(1);
		const bench = d?.exercises[0];
		expect(bench?.did).toEqual({ kg: 80, reps: 8, sets: 3 });
		// Hit 3×8 at RIR 2 in a free session: double progression adds load.
		expect(bench?.next.reason.code).toBe("dp_add_load");
		expect(bench?.next.kg).toBeGreaterThan(80);
		expect(d?.names[BENCH]).toContain("Bench");
		expect(d?.checks.deload.recommend).toBe(false);
		// Out of every signal there is, not out of the 2 it takes.
		expect(d?.checks.deload.of).toBe(4);
		expect(d?.checks.deload.dismissed).toBe(false);
	});

	test("an offline batch with two workouts logs only the latest, from today's state", async () => {
		const u = createTestUser();
		// Monday's and Wednesday's workouts reach the server together on Thursday.
		const mon = benchOps(Date.now() - 3 * DAY, 60);
		const wed = benchOps(Date.now() - DAY, 62.5);
		await sync(u, [...mon.ops, ...wed.ops]);
		const rows = decisionRows(u);
		expect(rows.map((r) => r.sessionId)).toEqual([wed.session]);
		const d = rows[0].decision as { exercises: { did: { kg: number } }[] };
		expect(d.exercises[0].did.kg).toBe(62.5);
		// Monday's "next time" would be Wednesday's state: none is shown for it.
		const monDetail = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${mon.session}`,
		);
		expect(monDetail.data.decision).toBeNull();
		const wedDetail = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${wed.session}`,
		);
		expect(wedDetail.data.decision?.recorded).toBe(true);
	});

	test("an older session synced or replayed later gets no log", async () => {
		const u = createTestUser();
		const newer = benchOps(Date.now() - DAY, 70);
		const older = benchOps(Date.now() - 4 * DAY, 65);
		await sync(u, newer.ops);
		await sync(u, older.ops);
		// Replayed with a later edit: already finished, so this op did not finish it.
		const replay = structuredClone(older.ops[0]) as {
			opId: string;
			row: { updatedAt: number };
		};
		replay.opId = randomUUID();
		replay.row.updatedAt += 60_000;
		await sync(u, [replay]);
		expect(decisionRows(u).map((r) => r.sessionId)).toEqual([newer.session]);
	});

	test("one sync batch with the sets and the finish logs the finished work", async () => {
		const u = createTestUser();
		const s = benchOps(Date.now() - DAY, 60);
		await sync(u, s.ops);
		const rows = decisionRows(u);
		expect(rows).toHaveLength(1);
		const d = rows[0].decision as { exercises: { did: { sets: number } }[] };
		expect(d.exercises[0].did.sets).toBe(3);
	});

	test("per user: another account's finish writes nothing for this one, and its log stays hidden", async () => {
		const a = createTestUser();
		const b = createTestUser();
		const s = benchOps(Date.now() - DAY, 70);
		await sync(a, s.ops);
		expect(decisionRows(a)).toHaveLength(1);
		expect(decisionRows(b)).toHaveLength(0);
		// B replaying A's ops is refused (the ids are A's), so B still gets no entry.
		await sync(b, s.ops);
		expect(decisionRows(b)).toHaveLength(0);
		expect(decisionRows(a)).toHaveLength(1);
		const res = await call(b, "GET", `/api/sessions/${s.session}`);
		expect(res.status).toBe(404);
	});

	test("the Health & energy goal gets no lifting decisions", async () => {
		const u = createTestUser();
		await call(u, "PUT", "/api/goal", { goal: "health", health: HEALTH });
		await sync(u, benchOps(Date.now() - DAY, 20).ops);
		expect(decisionRows(u)).toHaveLength(0);
		const status = (await call<AdaptDto>(u, "GET", "/api/adapt")).data;
		expect(status.goal).toBe("health");
		expect(status.rules.last).toBeNull();
		expect(status.health?.lastSessionAt).not.toBeNull();
		expect(status.ai.reviewAvailable).toBe(false);
		expect(status.ai.nextReview).toBeNull();
	});

	test("after switching to Health & energy, a stored lifting log is not shown", async () => {
		const u = createTestUser();
		const s = benchOps(Date.now() - DAY, 40);
		await sync(u, s.ops);
		expect(decisionRows(u)).toHaveLength(1);
		await call(u, "PUT", "/api/goal", { goal: "health", health: HEALTH });
		const detail = await call<SessionDetail>(
			u,
			"GET",
			`/api/sessions/${s.session}`,
		);
		expect(detail.status).toBe(200);
		expect(detail.data.decision).toBeNull();
		expect(
			(await call<AdaptDto>(u, "GET", "/api/adapt")).data.rules.last,
		).toBeNull();
	});
});

describe("status endpoint", () => {
	test("never run: no workout, no AI call, no review, automatic review off", async () => {
		const u = createTestUser();
		const { status, data } = await call<AdaptDto>(u, "GET", "/api/adapt");
		expect(status).toBe(200);
		expect(data.goal).toBe("strength");
		expect(data.rules.last).toBeNull();
		expect(data.ai).toMatchObject({
			lastCall: null,
			lastReview: null,
			weeklyReviewAuto: false,
			nextReview: null,
			spend: { costUsd: 0, calls: 0 },
			pendingDrafts: 0,
		});
	});

	test("automatic review on but the coach off: no next run is promised", async () => {
		const u = createTestUser();
		await call(u, "PUT", "/api/coach/settings", { weeklyReviewAuto: true });
		const { data } = await call<AdaptDto>(u, "GET", "/api/adapt");
		expect(data.ai.enabled).toBe(false);
		expect(data.ai.weeklyReviewAuto).toBe(true);
		expect(data.ai.nextReview).toBeNull();
	});

	test("isolated per user: one account's workouts, AI calls and reviews never show for another", async () => {
		const a = createTestUser();
		const b = createTestUser();
		await sync(a, benchOps(Date.now() - DAY, 90).ops);
		asUser(a, () =>
			db
				.insert(aiCalls)
				.values({
					userId: a.id,
					task: "weekly_review",
					model: "test/model",
					costUsd: 0.01,
					ok: true,
				})
				.run(),
		);
		await call(a, "POST", "/api/coach/review", {});
		const sa = (await call<AdaptDto>(a, "GET", "/api/adapt")).data;
		const sb = (await call<AdaptDto>(b, "GET", "/api/adapt")).data;
		expect(sa.rules.last?.exercises[0].did.kg).toBe(90);
		expect(sa.ai.lastCall?.task).toBe("weekly_review");
		expect(sa.ai.lastReview?.narrative).toBe(false);
		expect(sa.ai.spend.calls).toBe(1);
		expect(sb.rules.last).toBeNull();
		expect(sb.ai.lastCall).toBeNull();
		expect(sb.ai.lastReview).toBeNull();
		expect(sb.ai.spend.calls).toBe(0);
		expect(JSON.stringify(sb)).not.toContain(a.id);
	});

	test("an AI call still in flight shows as running, a stale or failed one as not finished", async () => {
		const u = createTestUser();
		const callRow = (createdAt: number, ok: boolean, error: string | null) =>
			asUser(u, () =>
				db
					.insert(aiCalls)
					.values({
						userId: u.id,
						task: "coach_chat",
						model: "test/model",
						costUsd: 0.01,
						ok,
						error,
						createdAt,
					})
					.run(),
			);
		const state = async () =>
			(await call<AdaptDto>(u, "GET", "/api/adapt")).data.ai.lastCall?.state;
		// Reserved and not settled (src/server/coach/client.ts reserveCall).
		callRow(Date.now() - 20 * 60_000, false, "in progress");
		expect(await state()).toBe("failed");
		callRow(Date.now() - 30_000, false, "in progress");
		expect(await state()).toBe("running");
		callRow(Date.now(), true, null);
		expect(await state()).toBe("ok");
	});

	test("a session finished before the log existed is worked out live, not stored", async () => {
		const u = createTestUser();
		const s = benchOps(Date.now() - DAY, 50);
		await sync(u, s.ops);
		asUser(u, () =>
			db.delete(engineDecisions).where(eq(engineDecisions.userId, u.id)).run(),
		);
		const { data } = await call<AdaptDto>(u, "GET", "/api/adapt");
		expect(data.rules.last?.sessionId).toBe(s.session);
		expect(data.rules.last?.recorded).toBe(false);
		expect(decisionRows(u)).toHaveLength(0);
	});
});

describe("next weekly review", () => {
	const at = (iso: string) => Date.parse(iso);
	const sthlm = "Europe/Stockholm";

	test("midweek: the coming Sunday at 18:00 local", () => {
		// Wed 2 Dec 2026 → Sun 6 Dec, 18:00 CET = 17:00 UTC.
		expect(nextWeeklyReview(at("2026-12-02T12:00:00Z"), sthlm, false)).toEqual({
			at: at("2026-12-06T17:00:00Z"),
			due: false,
		});
	});

	test("Sunday before 18:00: today at 18:00", () => {
		expect(nextWeeklyReview(at("2026-12-06T15:59:00Z"), sthlm, false)).toEqual({
			at: at("2026-12-06T17:00:00Z"),
			due: false,
		});
	});

	test("Sunday evening: due now until this week's review exists, then next Sunday", () => {
		const now = at("2026-12-06T18:30:00Z");
		expect(nextWeeklyReview(now, sthlm, false)).toEqual({ at: now, due: true });
		expect(nextWeeklyReview(now, sthlm, true)).toEqual({
			at: at("2026-12-13T17:00:00Z"),
			due: false,
		});
	});

	test("across daylight-saving changes the local hour stays 18:00", () => {
		// Summer time starts Sun 29 Mar 2026: 18:00 CEST = 16:00 UTC.
		expect(nextWeeklyReview(at("2026-03-27T10:00:00Z"), sthlm, false).at).toBe(
			at("2026-03-29T16:00:00Z"),
		);
		// It ends Sun 25 Oct 2026: 18:00 CET = 17:00 UTC.
		expect(nextWeeklyReview(at("2026-10-24T10:00:00Z"), sthlm, false).at).toBe(
			at("2026-10-25T17:00:00Z"),
		);
	});

	test("UTC and an unknown time zone fall back to UTC", () => {
		expect(nextWeeklyReview(at("2026-12-02T12:00:00Z"), "UTC", false).at).toBe(
			at("2026-12-06T18:00:00Z"),
		);
		expect(
			nextWeeklyReview(at("2026-12-02T12:00:00Z"), "Not/AZone", false).at,
		).toBe(at("2026-12-06T18:00:00Z"));
	});
});

const HEALTH = {
	ageBand: "30-49",
	activity: { days: 2, minutes: 30, strengthDays: 1, walk30: "yes" },
	equipment: {
		items: ["bands", "dumbbells", "mat"],
		bands: ["light", "heavy"],
		dumbbellsKg: [4, 6],
		kettlebellsKg: [],
		gym: "occasionally",
	},
	days: [0, 2, 4],
	minutes: 30,
	gymDays: [2],
	tenMinute: true,
	prefs: {
		likes: ["walking"],
		dislikes: ["running"],
		floorOk: true,
		jumpOk: false,
		outdoor: "both",
	},
	runPath: false,
	screen: { answers: null, cleared: null, assessed: false, regions: [] },
	pregnancy: { status: "none", since: null, due: null },
	checkinMode: "daily",
	cues: [],
	detailed: false,
	tz: "Europe/Stockholm",
};
