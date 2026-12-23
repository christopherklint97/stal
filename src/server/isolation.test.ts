// Two accounts, one database. User B gets data of every kind; then every API route (taken
// from the router itself, so a new route without a case here fails) is called as user A,
// aimed at B's ids where the route takes one. Nothing A gets back may contain B's ids or text,
// and none of B's rows may change.
import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { db, sqlite } from "#/db/index.ts";
import {
	coachConversations,
	coachMessages,
	painFlags,
	personalRecords,
} from "#/db/schema/index.ts";
import type { RunningDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor, ORIGIN } from "#/test/users.ts";
import { apiRoutes, handleApi } from "./api.ts";
import { rememberLogin } from "./auth.ts";
import type { RequestUser } from "./context.ts";
import { createDraft } from "./drafts.ts";
import { ensureExercises } from "./exercise-seed.ts";

const MARK = "ZEBRA-B-SECRET";
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const now = Date.now();

const a = createTestUser("iso-api-a");
const b = createTestUser("iso-api-b");

async function call(
	user: RequestUser,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return handleApi(
		new Request(`${ORIGIN}${path}`, {
			method,
			headers: headersFor(
				user,
				body === undefined ? {} : { "content-type": "application/json" },
			),
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
}

async function ok<T>(
	user: RequestUser,
	method: string,
	path: string,
	body?: unknown,
) {
	const res = await call(user, method, path, body);
	if (!res.ok)
		throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
	return (await res.json()) as T;
}

/** Every table with a user_id column, plus custom exercises (owner_user_id). */
function personalTables(): { table: string; column: string }[] {
	const tables = sqlite
		.query<{ name: string }, []>(
			"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'",
		)
		.all();
	const out: { table: string; column: string }[] = [];
	for (const { name } of tables) {
		const cols = sqlite
			.query<{ name: string }, []>(`PRAGMA table_info("${name}")`)
			.all();
		for (const c of cols)
			if (c.name === "user_id" || c.name === "owner_user_id")
				out.push({ table: name, column: c.name });
	}
	return out;
}

/** All of a user's rows, table by table. */
function snapshot(userId: string): Record<string, unknown[]> {
	const out: Record<string, unknown[]> = {};
	for (const { table, column } of personalTables())
		out[table] = sqlite
			.query(`SELECT * FROM "${table}" WHERE "${column}" = ? ORDER BY rowid`)
			.all(userId);
	out.users = sqlite.query("SELECT * FROM users WHERE id = ?").all(userId);
	return out;
}

/** Every id-like value of B's rows (ids and foreign keys), as strings. */
function idsOf(snap: Record<string, unknown[]>): Set<string> {
	const ids = new Set<string>();
	for (const rows of Object.values(snap))
		for (const row of rows as Record<string, unknown>[])
			for (const [k, v] of Object.entries(row))
				if (
					typeof v === "string" &&
					(k === "id" || k.endsWith("_id")) &&
					v.length >= 16 &&
					k !== "exercise_id" // shared library exercises are not B's
				)
					ids.add(v);
	return ids;
}

type Ids = {
	session: string;
	entry: string;
	set: string;
	exercise: string;
	routine: string;
	programme: string;
	draft: string;
	conversation: string;
	painFlag: string;
	run: string;
	plannedKey: string;
	timer: string;
	endpoint: string;
	activity: string;
};
let ids: Ids;
let before: Record<string, unknown[]>;
let secretIds: Set<string>;

beforeAll(async () => {
	await ensureExercises(db);
	const session = randomUUID();
	const entry = randomUUID();
	const set = randomUUID();
	const t = now - DAY;
	const exercise = (
		await ok<{ id: string }>(b, "POST", "/api/exercises", {
			name: `${MARK} curl`,
			loadType: "dumbbell",
			primary: ["biceps"],
		})
	).id;
	await ok(b, "POST", "/api/sync", {
		userId: b.id,
		ops: [
			{
				opId: randomUUID(),
				kind: "session",
				row: {
					id: session,
					routineId: null,
					programmeId: null,
					title: `${MARK} session`,
					startedAt: t,
					endedAt: t + 3600_000,
					tz: "Europe/Stockholm",
					notes: MARK,
					sessionRpe: 7,
					updatedAt: t,
					deletedAt: null,
				},
			},
			{
				opId: randomUUID(),
				kind: "entry",
				row: {
					id: entry,
					sessionId: session,
					exerciseId: exercise,
					position: 0,
					supersetGroup: null,
					restSeconds: 90,
					notes: MARK,
					replacedExerciseId: null,
					targetSets: 3,
					targetRepMin: 8,
					targetRepMax: 12,
					targetRir: 2,
					targetLoadKg: 14,
					updatedAt: t,
					deletedAt: null,
				},
			},
			{
				opId: randomUUID(),
				kind: "set",
				row: {
					id: set,
					sessionId: session,
					sessionExerciseId: entry,
					exerciseId: exercise,
					position: 0,
					setType: "working",
					weightKg: 14,
					reps: 10,
					rpe: null,
					rir: 2,
					completedAt: t,
					notes: MARK,
					targetReps: 10,
					targetWeightKg: 14,
					targetRir: 2,
					updatedAt: t,
					deletedAt: null,
				},
			},
		],
	});
	const routine = (
		await ok<{ id: string }>(b, "POST", "/api/routines", {
			name: `${MARK} routine`,
			notes: MARK,
			exercises: [
				{
					exerciseId: exercise,
					sets: 3,
					repMin: 8,
					repMax: 12,
					restSeconds: 90,
				},
			],
		})
	).id;
	const programme = (
		await ok<{ id: string }>(b, "POST", "/api/programme", {
			daysPerWeek: 3,
			rampWeeks: 2,
			monthsOff: 3,
			startDate: iso(now - 7 * DAY),
			baselines: {},
		})
	).id;
	await ok(b, "PUT", "/api/settings", { gym: { barKg: 15 } }).catch(() => null);
	await ok(b, "PUT", "/api/coach/settings", { monthlyCapUsd: 3.21 });
	await ok(b, "PUT", "/api/me", { displayName: MARK, locale: "sv" });
	// The Health & energy goal: profile, a check-in, an activity and the week (made on read).
	await ok(b, "PUT", "/api/goal", {
		goal: "health",
		health: {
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
			cues: [{ label: "A", day: 0, time: "07:30", place: MARK }],
			detailed: false,
			tz: "Europe/Stockholm",
		},
	});
	await ok(b, "PUT", "/api/checkins", {
		date: iso(now),
		energy: 2,
		mood: 4,
		sleep: 3,
		ill: "none",
	});
	const activity = (
		await ok<{ id: string }>(b, "POST", "/api/activities", {
			kind: "brisk_walk",
			date: iso(now),
			minutes: 34,
		})
	).id;
	await ok(b, "GET", "/api/bootstrap");
	const running = await ok<RunningDto>(b, "POST", "/api/running/plan", {
		goal: "5k",
		startDate: iso(now - 7 * DAY),
		runWeekdays: [1, 3, 5],
		ready: true,
	});
	const plannedKey =
		running.week?.runs.find((r) => r.status === "planned")?.key ??
		running.week?.runs[0]?.key ??
		"none";
	const run = (
		await ok<{ id: string }>(b, "POST", "/api/runs", {
			date: `${iso(now - 2 * DAY)}T07:00`,
			tz: "Europe/Stockholm",
			distanceKm: 4.2,
			durationMin: 31,
			avgHr: 147,
			title: `${MARK} run`,
			notes: MARK,
		})
	).id;
	await ok(b, "POST", `/api/runs/${run}/checkin`, {
		kind: "after_run",
		score: 1,
		note: MARK,
	});
	const timer = randomUUID();
	await ok(b, "POST", "/api/rest-timer", {
		id: timer,
		endsAt: now + 60 * 60_000,
		label: MARK,
		sessionId: session,
	});
	const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
	await ok(b, "POST", "/api/push/subscribe", {
		endpoint,
		keys: { p256dh: "BKey", auth: "auth" },
	});
	// A hidden shared exercise (per-user preference) and a personal record.
	await ok(b, "POST", "/api/exercises/Barbell_Squat/archive", {
		archived: true,
	});
	db.insert(personalRecords)
		.values({
			id: randomUUID(),
			userId: b.id,
			exerciseId: exercise,
			kind: "weight",
			value: 14,
			weightKg: 14,
			setLogId: set,
			sessionId: session,
			achievedAt: t,
		})
		.run();
	// An address B signed in from (login records are never returned by the API).
	rememberLogin(b.id, "198.51.100.200");
	const conversation = randomUUID();
	const painFlag = randomUUID();
	let draft = "";
	asUser(b, () => {
		db.insert(coachConversations)
			.values({ id: conversation, userId: b.id, title: MARK, updatedAt: now })
			.run();
		db.insert(coachMessages)
			.values({
				id: randomUUID(),
				userId: b.id,
				conversationId: conversation,
				role: "user",
				content: MARK,
				createdAt: now,
			})
			.run();
		db.insert(painFlags)
			.values({
				id: painFlag,
				userId: b.id,
				region: "knee",
				level: "amber",
				rule: "test",
				note: MARK,
				expiresAt: now + 7 * DAY,
			})
			.run();
		draft = createDraft({
			source: "coach",
			conversationId: conversation,
			payload: {
				kind: "tweak_exercise",
				exerciseId: exercise,
				changes: { sets: 4 },
			},
			rationale: MARK,
		}).id;
	});
	ids = {
		session,
		entry,
		set,
		exercise,
		routine,
		programme,
		draft,
		conversation,
		painFlag,
		run,
		plannedKey,
		timer,
		endpoint,
		activity,
	};
	// A has some data of its own, so routes have something to return.
	await ok(a, "POST", "/api/runs", {
		date: `${iso(now - DAY)}T07:00`,
		durationMin: 20,
		title: "A's run",
	});
	before = snapshot(b.id);
	secretIds = idsOf(before);
});

/** The body A sends to each write route: aimed at B's rows where the route takes ids. */
function caseFor(
	method: string,
	pattern: string,
): { path: string; body?: unknown } | null {
	const path = pattern
		.replace(":id", () => {
			if (pattern.startsWith("/api/sessions")) return ids.session;
			if (pattern.startsWith("/api/exercises")) return ids.exercise;
			if (pattern.startsWith("/api/routines")) return ids.routine;
			if (pattern.startsWith("/api/programme")) return ids.programme;
			if (pattern.startsWith("/api/drafts")) return ids.draft;
			if (pattern.startsWith("/api/pain-flags")) return ids.painFlag;
			if (pattern.startsWith("/api/coach/conversations"))
				return ids.conversation;
			if (pattern.startsWith("/api/runs")) return ids.run;
			if (pattern.startsWith("/api/rest-timer")) return ids.timer;
			if (pattern.startsWith("/api/activities")) return ids.activity;
			if (pattern.startsWith("/api/week/items")) return "S-A";
			throw new Error(`no B id for ${pattern}`);
		})
		.replace(":key", ids.plannedKey);
	const t = now;
	const bodies: Record<string, unknown> = {
		"PUT /api/me": { displayName: "A" },
		"POST /api/auth/password": {
			current: "not A's password",
			next: "irrelevant-123",
		},
		"POST /api/sync": {
			userId: a.id,
			ops: [
				{
					opId: randomUUID(),
					kind: "session",
					row: {
						id: ids.session,
						routineId: null,
						programmeId: null,
						title: "hijack",
						startedAt: t,
						endedAt: null,
						tz: "UTC",
						notes: "hijack",
						sessionRpe: null,
						updatedAt: t + DAY,
						deletedAt: t + DAY,
					},
				},
				{
					opId: randomUUID(),
					kind: "set",
					row: {
						id: ids.set,
						sessionId: ids.session,
						sessionExerciseId: ids.entry,
						exerciseId: ids.exercise,
						position: 0,
						setType: "working",
						weightKg: 1,
						reps: 1,
						rpe: null,
						rir: null,
						completedAt: t,
						notes: "hijack",
						targetReps: null,
						targetWeightKg: null,
						targetRir: null,
						updatedAt: t + DAY,
						deletedAt: null,
					},
				},
			],
		},
		"POST /api/exercises": {
			id: ids.exercise,
			name: "hijack",
			loadType: "dumbbell",
			primary: ["chest"],
		},
		"POST /api/exercises/:id/archive": { archived: true },
		"POST /api/routines": {
			id: ids.routine,
			name: "hijack",
			exercises: [
				{
					exerciseId: ids.exercise,
					sets: 1,
					repMin: 1,
					repMax: 1,
					restSeconds: 0,
				},
			],
		},
		"POST /api/programme": {
			daysPerWeek: 4,
			rampWeeks: 2,
			monthsOff: 1,
			startDate: iso(now),
			baselines: {},
		},
		"POST /api/programme/deload": { action: "dismiss" },
		"POST /api/programme/next-block": { weeks: 4 },
		"POST /api/drafts": {
			payload: {
				kind: "tweak_exercise",
				exerciseId: ids.exercise,
				changes: { sets: 5 },
			},
		},
		"PUT /api/coach/settings": { monthlyCapUsd: 1 },
		"POST /api/coach/messages": {
			conversationId: ids.conversation,
			text: "hello",
		},
		"POST /api/running/plan": {
			goal: "10k",
			startDate: iso(now),
			runWeekdays: [2, 4],
			ready: true,
		},
		"PUT /api/running/settings": { goal: "half" },
		"POST /api/running/planned/:key/move": { date: iso(now + DAY) },
		"POST /api/runs": {
			date: iso(now),
			durationMin: 10,
			plannedKey: ids.plannedKey,
		},
		"PATCH /api/runs/:id": { notes: "hijack", distanceKm: 1 },
		"POST /api/runs/:id/checkin": { kind: "next_morning", score: 9 },
		"PUT /api/settings": { gym: { barKg: 20 } },
		"PUT /api/goal": { goal: "strength" },
		"PUT /api/checkins": {
			date: iso(now),
			energy: 5,
			mood: 5,
			sleep: 5,
			ill: "none",
		},
		"POST /api/activities": { kind: "cycling", date: iso(now), minutes: 10 },
		"PATCH /api/week/items/:id": { status: "skipped" },
		"POST /api/rest-timer": {
			id: ids.timer,
			endsAt: now + 1000,
			label: "hijack",
			sessionId: ids.session,
		},
		"POST /api/push/subscribe": {
			endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
			keys: { p256dh: "AKey", auth: "a" },
		},
		"POST /api/push/unsubscribe": { endpoint: ids.endpoint },
	};
	const key = `${method} ${pattern}`;
	if (method === "GET" || method === "DELETE") return { path };
	if (key in bodies) return { path, body: bodies[key] };
	// Writes without a body (archive, apply, reject, review, sync with the coach, logout…).
	return { path, body: {} };
}

/** Queries for list routes, so paging and ranges reach B's data if unscoped. */
const QUERY: Record<string, string> = {
	"/api/volume": `?from=${now - 14 * DAY}&to=${now + DAY}`,
	"/api/sessions": `?before=${now + DAY}`,
	"/api/runs": `?before=${now + DAY}`,
	"/api/stats": "?period=all",
	"/api/exercises/:id/sessions": `?before=${now + DAY}`,
	"/api/drafts": "?status=pending,applied,rejected,blocked,expired",
};

/** B's ids or text in a response. Ids A itself sent (echoed back in a validation result,
 * say) are not a leak: A already had them. */
function leaks(text: string, sent: unknown): string[] {
	const echoed = JSON.stringify(sent ?? null);
	const found: string[] = [];
	if (text.includes(MARK)) found.push(MARK);
	for (const id of secretIds)
		if (text.includes(id) && !echoed.includes(id)) found.push(id);
	return found;
}

describe("API isolation between accounts", () => {
	test("B was seeded with every kind of personal row", () => {
		const empty = Object.entries(before)
			.filter(([, rows]) => rows.length === 0)
			.map(([t]) => t);
		// Tables B legitimately has nothing in (imports, health data, the owner's Garmin data,
		// coach usage, reviews): everything else must be seeded so a leak would show.
		const allowedEmpty = new Set([
			"fit_file",
			"health_metric",
			"ai_call",
			"coach_review",
			"programme_week",
		]);
		expect(empty.filter((t) => !allowedEmpty.has(t))).toEqual([]);
	});

	const cases = apiRoutes.filter((r) => r.pattern !== "/api/health");
	test("every route is covered", () => {
		for (const r of cases) expect(caseFor(r.method, r.pattern)).not.toBeNull();
	});

	for (const r of cases) {
		test(`${r.method} ${r.pattern} as A: no B data out`, async () => {
			const c = caseFor(r.method, r.pattern);
			if (!c) throw new Error("no case");
			const res = await call(
				a,
				r.method,
				c.path + (QUERY[r.pattern] ?? ""),
				c.body,
			);
			const text = new TextDecoder("utf-8", { fatal: false }).decode(
				await res.arrayBuffer(),
			);
			expect({
				route: `${r.method} ${r.pattern}`,
				leaks: leaks(text, c.body),
			}).toEqual({
				route: `${r.method} ${r.pattern}`,
				leaks: [],
			});
			if (r.pattern.includes(":id") && r.method === "GET")
				expect(res.status).toBe(404);
		});
	}

	test("none of B's rows changed", () => {
		const after = snapshot(b.id);
		for (const table of Object.keys(before))
			expect({ table, rows: after[table] }).toEqual({
				table,
				rows: before[table],
			});
	});

	test("B still sees all of it", async () => {
		const res = await call(b, "GET", `/api/sessions/${ids.session}`);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain(MARK);
		expect((await call(b, "GET", `/api/runs/${ids.run}`)).status).toBe(200);
		expect((await call(b, "GET", `/api/drafts/${ids.draft}`)).status).toBe(200);
	});

	test("a queued batch from another account is refused (409), nothing applied", async () => {
		const res = await call(a, "POST", "/api/sync", { userId: b.id, ops: [] });
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "user_mismatch" });
	});
});
