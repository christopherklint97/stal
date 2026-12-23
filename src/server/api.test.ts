import { beforeAll, describe, expect, test } from "bun:test";
import { db } from "#/db/index.ts";
import type {
	Bootstrap,
	ExerciseDetail,
	HistorySession,
	SessionDetail,
} from "#/lib/api-types.ts";
import type {
	EntryRow,
	SessionRow,
	SetRow,
	SyncResponse,
} from "#/lib/sync-ops.ts";
import { createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";

const alice = createTestUser("alice");
const bob = createTestUser("bob");

const callAs = async <T = unknown>(
	user: RequestUser,
	method: string,
	path: string,
	data?: unknown,
) => {
	const res = await handleApi(
		new Request(`http://127.0.0.1:3290${path}`, {
			method,
			headers: headersFor(user),
			body: data === undefined ? undefined : JSON.stringify(data),
		}),
	);
	return {
		status: res.status,
		data: (await res.json().catch(() => null)) as T,
		res,
	};
};
const call = <T = unknown>(method: string, path: string, data?: unknown) =>
	callAs<T>(alice, method, path, data);

beforeAll(() => ensureExercises(db));

let clock = Date.UTC(2026, 11, 1, 17, 0);
const tick = () => (clock += 60_000);

const session = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({
	id,
	routineId: null,
	programmeId: null,
	title: "Upper",
	startedAt: clock,
	endedAt: null,
	tz: "Europe/Stockholm",
	notes: "",
	sessionRpe: null,
	updatedAt: tick(),
	deletedAt: null,
	...over,
});
const entry = (
	id: string,
	sessionId: string,
	exerciseId: string,
	over: Partial<EntryRow> = {},
): EntryRow => ({
	id,
	sessionId,
	exerciseId,
	position: 0,
	supersetGroup: null,
	restSeconds: 180,
	notes: "",
	replacedExerciseId: null,
	targetSets: 3,
	targetRepMin: 5,
	targetRepMax: 8,
	targetRir: 2,
	targetLoadKg: null,
	updatedAt: tick(),
	deletedAt: null,
	...over,
});
const set = (
	id: string,
	e: EntryRow,
	position: number,
	weightKg: number,
	reps: number,
	over: Partial<SetRow> = {},
): SetRow => ({
	id,
	sessionId: e.sessionId,
	sessionExerciseId: e.id,
	exerciseId: e.exerciseId,
	position,
	setType: "working",
	weightKg,
	reps,
	rpe: null,
	rir: null,
	completedAt: tick(),
	notes: "",
	targetReps: 8,
	targetWeightKg: weightKg,
	targetRir: 2,
	updatedAt: clock,
	deletedAt: null,
	...over,
});
let opSeq = 0;
const op = (kind: "session" | "entry" | "set", row: unknown) => ({
	opId: `op-${++opSeq}`,
	kind,
	row,
});
const sync = (ops: unknown[]) =>
	call<SyncResponse>("POST", "/api/sync", { ops, userId: alice.id });

const BENCH = "Barbell_Bench_Press_-_Medium_Grip";

describe("sync", () => {
	test("children before parents in one batch still apply; e1RM is derived", async () => {
		const s = session("s1");
		const e = entry("e1", "s1", BENCH);
		const a = set("x1", e, 0, 80, 8);
		const { data } = await sync([
			op("set", a),
			op("entry", e),
			op("session", s),
		]);
		expect(data.results.map((r) => r.status)).toEqual(["ok", "ok", "ok"]);
		const detail = (await call<SessionDetail>("GET", "/api/sessions/s1")).data;
		expect(detail.entries[0].sets[0]).toMatchObject({ weightKg: 80, reps: 8 });
	});

	test("replaying an op is harmless and older versions lose", async () => {
		const s = session("s1", { endedAt: tick() });
		const older = {
			...s,
			title: "Old title",
			endedAt: null,
			updatedAt: s.updatedAt - 10_000,
		};
		const res = await sync([
			op("session", s),
			op("session", s),
			op("session", older),
		]);
		expect(res.data.results.every((r) => r.status === "ok")).toBe(true);
		const detail = (await call<SessionDetail>("GET", "/api/sessions/s1")).data;
		expect(detail.session.title).toBe("Upper");
		expect(detail.session.endedAt).toBe(s.endedAt);
	});

	test("invalid ops and orphans are rejected individually", async () => {
		const { data } = await sync([
			{ opId: "bad", kind: "set", row: { id: "nope" } },
			op("set", set("x9", entry("missing", "s1", BENCH), 0, 50, 5)),
			op("entry", entry("e-unknown-ex", "s1", "No_Such_Exercise")),
		]);
		expect(data.results.map((r) => r.status)).toEqual([
			"rejected",
			"rejected",
			"rejected",
		]);
		const mismatched = set("x10", { ...entry("e1", "s1", BENCH) }, 1, 50, 5, {
			exerciseId: "Barbell_Squat",
		});
		expect((await sync([op("set", mismatched)])).data.results[0].status).toBe(
			"rejected",
		);
	});

	test("PRs: the first session is the baseline, the next heavier set is a PR", async () => {
		clock += 3 * 86_400_000;
		const s = session("s2");
		const e = entry("e2", "s2", BENCH);
		await sync([
			op("session", s),
			op("entry", e),
			op("set", set("x2", e, 0, 85, 8)),
		]);
		let detail = (await call<SessionDetail>("GET", "/api/sessions/s2")).data;
		expect(detail.prs.map((p) => p.kind).sort()).toEqual([
			"e1rm",
			"reps",
			"volume",
			"weight",
		]);
		// deleting the set removes its PRs
		const del = set("x2", e, 0, 85, 8, { deletedAt: tick(), updatedAt: clock });
		await sync([op("set", del)]);
		detail = (await call<SessionDetail>("GET", "/api/sessions/s2")).data;
		expect(detail.prs).toEqual([]);
		expect(detail.entries[0].sets).toEqual([]);
	});

	test("bootstrap: ghost values, recent e1RMs, bests and the active session", async () => {
		const { data } = await call<Bootstrap>("GET", "/api/bootstrap");
		expect(data.exercises.length).toBeGreaterThan(800);
		expect(data.lastPerformance[BENCH].sessionId).toBe("s1");
		expect(data.lastPerformance[BENCH].sets[0]).toMatchObject({
			weightKg: 80,
			reps: 8,
		});
		expect(data.recentE1rms[BENCH]).toEqual([101.3]);
		expect(data.bests[BENCH].weight).toBe(80);
		expect(data.activeSession?.session.id).toBe("s2");
		expect(data.settings.barKg).toBe(20);
	});

	test("deleting a session hides it from history and records", async () => {
		await sync([
			op(
				"session",
				session("s2", {
					startedAt: clock,
					deletedAt: tick(),
					updatedAt: clock + 1,
				}),
			),
		]);
		const list = (await call<HistorySession[]>("GET", "/api/sessions")).data;
		expect(list.map((s) => s.id)).toEqual(["s1"]);
		expect(list[0]).toMatchObject({ sets: 1, volumeKg: 640 });
		expect(list[0].exercises[0]).toMatchObject({
			exerciseId: BENCH,
			top: "80 × 8",
		});
		const ex = (await call<ExerciseDetail>("GET", `/api/exercises/${BENCH}`))
			.data;
		expect(ex.sessions).toHaveLength(1);
		expect(ex.exercise.primary).toContain("chest");
	});
});

describe("library, routines, programme, settings, export", () => {
	test("custom exercise and routine with a superset", async () => {
		const ex = await call<{ id: string }>("POST", "/api/exercises", {
			name: "Hack squat (gym machine)",
			loadType: "machine",
			primary: ["quadriceps"],
			secondary: ["glutes"],
		});
		expect(ex.status).toBe(200);
		expect(ex.data.id.startsWith("custom-")).toBe(true);
		const bad = await call("POST", "/api/exercises", {
			name: "",
			loadType: "machine",
			primary: [],
		});
		expect(bad.status).toBe(400);
		const r = await call<{ id: string }>("POST", "/api/routines", {
			name: "Legs",
			exercises: [
				{
					exerciseId: ex.data.id,
					sets: 3,
					repMin: 8,
					repMax: 12,
					restSeconds: 120,
				},
				{
					exerciseId: "Dumbbell_Bicep_Curl",
					sets: 3,
					repMin: 10,
					repMax: 15,
					restSeconds: 0,
					supersetGroup: "A",
				},
				{
					exerciseId: "Triceps_Pushdown_-_Rope_Attachment",
					sets: 3,
					repMin: 10,
					repMax: 15,
					restSeconds: 90,
					supersetGroup: "A",
				},
			],
		});
		expect(r.status).toBe(200);
		const boot = (await call<Bootstrap>("GET", "/api/bootstrap")).data;
		const legs = boot.routines.find((x) => x.id === r.data.id);
		expect(legs?.exercises.map((e) => e.supersetGroup)).toEqual([
			null,
			"A",
			"A",
		]);
		expect(boot.exercises.find((e) => e.id === ex.data.id)).toMatchObject({
			custom: true,
			loadType: "machine",
		});
		await call("POST", `/api/routines/${r.data.id}/archive`);
		expect(
			(await call<Bootstrap>("GET", "/api/bootstrap")).data.routines.some(
				(x) => x.id === r.data.id,
			),
		).toBe(false);
	});

	test("programme: persisted as planned sessions with baselines", async () => {
		const res = await call<{ id: string }>("POST", "/api/programme", {
			daysPerWeek: 4,
			rampWeeks: 3,
			monthsOff: 6,
			startDate: "2026-12-07",
			baselines: { squat: { weightKg: 140, reps: 5 } },
		});
		expect(res.status).toBe(200);
		const p = (await call<Bootstrap>("GET", "/api/bootstrap")).data.programme;
		expect(p?.sessions).toHaveLength(8 * 4);
		expect(p?.weeks.map((w) => w.phase)).toEqual([
			"ramp_in",
			"ramp_in",
			"ramp_in",
			"build",
			"build",
			"build",
			"build",
			"deload",
		]);
		expect(p?.baselineE1rm.Barbell_Squat).toBeCloseTo(
			140 * (1 + 5 / 30) * 0.85,
			6,
		);
		expect(p?.sessions[0]).toMatchObject({
			week: 1,
			day: 1,
			name: "Upper 1",
			doneSessionId: null,
		});
		expect(
			(await call("POST", "/api/programme", { daysPerWeek: 9 })).status,
		).toBe(400);
	});

	test("settings are normalised", async () => {
		const { data } = await call("PUT", "/api/settings", {
			barKg: 15,
			plates: [{ kg: 20, pairs: 4 }],
			warmups: false,
		});
		expect(data).toMatchObject({
			barKg: 15,
			plates: [{ kg: 20, pairs: 4 }],
			warmups: false,
			dumbbellStepKg: 2.5,
		});
		await call("PUT", "/api/settings", {});
	});

	test("export: JSON has everything, CSV one row per completed set", async () => {
		const json = await call<{
			sets: unknown[];
			sessions: unknown[];
			format: string;
		}>("GET", "/api/export");
		expect(json.data.format).toBe("stal-export");
		expect(json.data.sessions.length).toBe(2);
		const csv = await (
			await handleApi(
				new Request("http://127.0.0.1/api/export?format=csv", {
					headers: headersFor(alice),
				}),
			)
		).text();
		const lines = csv.trim().split("\r\n");
		expect(lines[0].startsWith("session_id,session_title,started_at")).toBe(
			true,
		);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain("Barbell Bench Press - Medium Grip");
	});

	test("without a session the API refuses", async () => {
		const res = await handleApi(
			new Request("http://127.0.0.1/api/bootstrap", {
				headers: headersFor(null),
			}),
		);
		expect(res.status).toBe(401);
	});

	test("unknown paths and methods", async () => {
		expect((await call("GET", "/api/nope")).status).toBe(404);
		expect((await call("DELETE", "/api/bootstrap")).status).toBe(405);
		expect((await call("GET", "/api/sessions/none")).status).toBe(404);
		expect((await call("POST", "/api/sync", "not json{")).status).toBe(400);
	});
});

describe("two users", () => {
	const syncAs = (user: RequestUser, ops: unknown[]) =>
		callAs<SyncResponse>(user, "POST", "/api/sync", { ops, userId: user.id });

	test("bootstrap names the signed-in user", async () => {
		const { data } = await callAs<Bootstrap>(bob, "GET", "/api/bootstrap");
		expect(data.user).toEqual({
			id: bob.id,
			username: "bob",
			displayName: bob.displayName,
			role: "member",
			locale: null,
		});
	});

	test("sync never overwrites another user's ids; their sessions look missing", async () => {
		const s = session("s1", { title: "Hijack", updatedAt: Date.now() + 1e9 });
		const e = entry("e1", "s1", BENCH, { updatedAt: Date.now() + 1e9 });
		const x = set("x1", e, 0, 200, 1, { updatedAt: Date.now() + 1e9 });
		const { data } = await syncAs(bob, [
			op("session", s),
			op("entry", e),
			op("set", x),
		]);
		expect(data.results.map((r) => r.status)).toEqual([
			"rejected",
			"rejected",
			"rejected",
		]);
		// Bob can't hang rows off Alice's session or entry either.
		const own = entry("bob-e", "s1", BENCH);
		const res = await syncAs(bob, [
			op("entry", own),
			op("set", set("bob-x", { ...e, id: "e1" }, 5, 50, 5)),
		]);
		expect(
			res.data.results.map((r) => (r.status === "rejected" ? r.error : null)),
		).toEqual(["unknown session", "unknown entry"]);
		const detail = (await call<SessionDetail>("GET", "/api/sessions/s1")).data;
		expect(detail.session.title).toBe("Upper");
		expect(detail.entries[0].sets[0]).toMatchObject({ weightKg: 80 });
		const theirs = await callAs<{ error: string }>(
			bob,
			"GET",
			"/api/sessions/s1",
		);
		const missing = await callAs<{ error: string }>(
			bob,
			"GET",
			"/api/sessions/none",
		);
		expect([theirs.status, theirs.data]).toEqual([
			missing.status,
			missing.data,
		]);
		const boot = (await callAs<Bootstrap>(bob, "GET", "/api/bootstrap")).data;
		expect(boot.lastPerformance[BENCH]).toBeUndefined();
		expect(boot.activeSession).toBeNull();
		expect(boot.routines).toEqual([]);
		expect(boot.programme).toBeNull();
		expect(
			(await callAs<HistorySession[]>(bob, "GET", "/api/sessions")).data,
		).toEqual([]);
	});

	test("PRs are per user", async () => {
		clock += 86_400_000;
		// Finished: the exercise page leaves out a workout in progress.
		const s = session("bob-s1", { endedAt: clock + 3_600_000 });
		const e = entry("bob-e1", "bob-s1", BENCH);
		const { data } = await syncAs(bob, [
			op("session", s),
			op("entry", e),
			op("set", set("bob-x1", e, 0, 60, 5)),
		]);
		expect(data.results.every((r) => r.status === "ok")).toBe(true);
		const bobEx = (
			await callAs<ExerciseDetail>(bob, "GET", `/api/exercises/${BENCH}`)
		).data;
		expect(bobEx.sessions.map((x) => x.sessionId)).toEqual(["bob-s1"]);
		expect(bobEx.records.every((r) => r.sessionId === "bob-s1")).toBe(true);
		const aliceEx = (
			await call<ExerciseDetail>("GET", `/api/exercises/${BENCH}`)
		).data;
		expect(aliceEx.sessions.map((x) => x.sessionId)).not.toContain("bob-s1");
		expect(aliceEx.records.some((r) => r.sessionId === "bob-s1")).toBe(false);
		// Bob's first bench session is his baseline, not a PR against Alice's.
		const detail = (
			await callAs<SessionDetail>(bob, "GET", "/api/sessions/bob-s1")
		).data;
		expect(detail.prs).toEqual([]);
	});

	test("hiding an exercise is per user; custom exercises are private", async () => {
		expect(
			(
				await callAs(bob, "POST", `/api/exercises/${BENCH}/archive`, {
					archived: true,
				})
			).status,
		).toBe(200);
		const archivedFor = async (user: RequestUser, id: string) =>
			(
				await callAs<Bootstrap>(user, "GET", "/api/bootstrap")
			).data.exercises.find((x) => x.id === id)?.archived;
		expect(await archivedFor(bob, BENCH)).toBe(true);
		expect(await archivedFor(alice, BENCH)).toBe(false);
		await callAs(bob, "POST", `/api/exercises/${BENCH}/archive`, {
			archived: false,
		});
		expect(await archivedFor(bob, BENCH)).toBe(false);

		const mine = await callAs<{ id: string }>(bob, "POST", "/api/exercises", {
			name: "Bob's press",
			loadType: "machine",
			primary: ["chest"],
		});
		const id = mine.data.id;
		expect(await archivedFor(bob, id)).toBe(false);
		expect(await archivedFor(alice, id)).toBeUndefined();
		const notFound = { status: 404, data: { error: "not found" } };
		const pick = (r: { status: number; data: unknown }) => ({
			status: r.status,
			data: r.data,
		});
		expect(pick(await call("GET", `/api/exercises/${id}`))).toEqual(notFound);
		expect(
			pick(
				await call("POST", `/api/exercises/${id}/archive`, { archived: true }),
			),
		).toEqual(notFound);
		expect(
			pick(
				await call("POST", "/api/exercises", {
					id,
					name: "Mine now",
					loadType: "machine",
					primary: ["chest"],
				}),
			),
		).toEqual(notFound);
		// Alice can't use it in a routine or log it.
		expect(
			(
				await call("POST", "/api/routines", {
					name: "Borrowed",
					exercises: [
						{ exerciseId: id, sets: 3, repMin: 8, repMax: 12, restSeconds: 90 },
					],
				})
			).status,
		).toBe(400);
		const res = await sync([
			op("session", session("alice-s9")),
			op("entry", entry("alice-e9", "alice-s9", id)),
		]);
		expect(res.data.results.map((r) => r.status)).toEqual(["ok", "rejected"]);
		expect(
			(await callAs<ExerciseDetail>(bob, "GET", `/api/exercises/${id}`)).data
				.exercise.name,
		).toBe("Bob's press");
	});

	test("settings and routines are per user", async () => {
		await callAs(bob, "PUT", "/api/settings", { barKg: 10 });
		expect(
			(await callAs<Bootstrap>(bob, "GET", "/api/bootstrap")).data.settings
				.barKg,
		).toBe(10);
		expect(
			(await call<Bootstrap>("GET", "/api/bootstrap")).data.settings.barKg,
		).toBe(20);
		const r = await call<{ id: string }>("POST", "/api/routines", {
			name: "Alice's",
			exercises: [],
		});
		expect(
			(await callAs(bob, "POST", `/api/routines/${r.data.id}/archive`)).status,
		).toBe(404);
		expect(
			(
				await callAs(bob, "POST", "/api/routines", {
					id: r.data.id,
					name: "Taken",
					exercises: [],
				})
			).status,
		).toBe(404);
		expect(
			(await call<Bootstrap>("GET", "/api/bootstrap")).data.routines.find(
				(x) => x.id === r.data.id,
			)?.name,
		).toBe("Alice's");
	});

	test("export holds only the signed-in user's data", async () => {
		const { data } = await callAs<{
			sessions: { id: string }[];
			sets: unknown[];
			customExercises: { name: string }[];
		}>(bob, "GET", "/api/export");
		expect(data.sessions.map((s) => s.id)).toEqual(["bob-s1"]);
		expect(data.sets).toHaveLength(1);
		expect(data.customExercises.map((e) => e.name)).toEqual(["Bob's press"]);
		expect(JSON.stringify(data)).not.toContain(alice.id);
	});
});
