import { beforeAll, describe, expect, test } from "bun:test";
import { db } from "#/db/index.ts";
import { ensureExercises } from "#/server/exercise-seed.ts";
import { sessionDetail } from "#/server/history.ts";
import { applyOps } from "#/server/sync.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { MemoryStore, Outbox, type Transport } from "./outbox.ts";
import type { EntryRow, SessionRow, SetRow } from "./sync-ops.ts";

beforeAll(() => ensureExercises(db));

const me = createTestUser();
const user = () => me.id;
const server: Transport = async (ops, userId) => {
	expect(userId).toBe(me.id);
	return asUser(me, () => ({ results: applyOps(ops) }));
};
const offline: Transport = async () => {
	throw new TypeError("Failed to fetch");
};

let t = Date.UTC(2026, 11, 2, 7, 0);
const now = () => ++t;

const session = (id: string): SessionRow => ({
	id,
	routineId: null,
	programmeId: null,
	title: "Lower",
	startedAt: t,
	endedAt: null,
	tz: "UTC",
	notes: "",
	sessionRpe: null,
	updatedAt: now(),
	deletedAt: null,
});
const entry = (id: string, sessionId: string): EntryRow => ({
	id,
	sessionId,
	exerciseId: "Barbell_Squat",
	position: 0,
	supersetGroup: null,
	restSeconds: 180,
	notes: "",
	replacedExerciseId: null,
	targetSets: 3,
	targetRepMin: 5,
	targetRepMax: 8,
	targetRir: 3,
	targetLoadKg: null,
	updatedAt: now(),
	deletedAt: null,
});
const set = (
	id: string,
	e: EntryRow,
	weightKg: number,
	reps: number | null,
): SetRow => ({
	id,
	sessionId: e.sessionId,
	sessionExerciseId: e.id,
	exerciseId: e.exerciseId,
	position: 0,
	setType: "working",
	weightKg,
	reps,
	rpe: null,
	rir: null,
	completedAt: reps == null ? null : now(),
	notes: "",
	targetReps: 8,
	targetWeightKg: weightKg,
	targetRir: 3,
	updatedAt: now(),
	deletedAt: null,
});

describe("outbox", () => {
	test("a write the server skipped (newer or deleted there) leaves the queue and is reported", async () => {
		const box = new Outbox(new MemoryStore(), user, now);
		const s = session("ob-st1");
		const e = entry("ob-ste1", s.id);
		await box.enqueue("session", s);
		await box.enqueue("set", set("ob-stx1", e, 100, 5));
		const res = await box.flush(async (ops) => ({
			results: ops.map((o) =>
				o.kind === "set"
					? { opId: o.opId, status: "ok" as const, stale: true as const }
					: { opId: o.opId, status: "ok" as const },
			),
		}));
		expect(res).toEqual({ sent: 2, rejected: 0, left: 0, stale: ["ob-stx1"] });
		expect(await box.pending()).toHaveLength(0);
	});

	test("offline: nothing is lost, everything syncs once back online", async () => {
		const store = new MemoryStore();
		const box = new Outbox(store, user, now);
		const s = session("ob-s1");
		const e = entry("ob-e1", s.id);
		await box.enqueue("session", s);
		await box.enqueue("entry", e);
		await box.enqueue("set", set("ob-x1", e, 100, 5));
		await expect(box.flush(offline)).rejects.toThrow("Failed to fetch");
		expect(await box.pending()).toHaveLength(3);
		expect(await box.flush(server)).toEqual({
			sent: 3,
			rejected: 0,
			left: 0,
			stale: [],
		});
		expect(
			asUser(me, () => sessionDetail("ob-s1")).entries[0].sets[0],
		).toMatchObject({
			weightKg: 100,
			reps: 5,
		});
	});

	test("repeated edits of one row collapse into its latest version, in its first place", async () => {
		const box = new Outbox(new MemoryStore(), user, now);
		const s = session("ob-s2");
		const e = entry("ob-e2", s.id);
		await box.enqueue("session", s);
		await box.enqueue("entry", e);
		await box.enqueue("set", set("ob-x2", e, 100, null));
		await box.enqueue("session", {
			...s,
			notes: "felt good",
			updatedAt: now(),
		});
		await box.enqueue("set", set("ob-x2", e, 102.5, 6));
		const pending = await box.pending();
		expect(pending.map((p) => p.kind)).toEqual(["session", "entry", "set"]);
		expect(pending[0].row).toMatchObject({ notes: "felt good" });
		expect(pending[2].row).toMatchObject({ weightKg: 102.5, reps: 6 });
		await box.flush(server);
		expect(asUser(me, () => sessionDetail("ob-s2")).session.notes).toBe(
			"felt good",
		);
	});

	test("a row rewritten while its op is in flight is sent again", async () => {
		const box = new Outbox(new MemoryStore(), user, now);
		const s = session("ob-s3");
		const e = entry("ob-e3", s.id);
		await box.enqueue("session", s);
		await box.enqueue("entry", e);
		await box.enqueue("set", set("ob-x3", e, 60, 8));
		let first = true;
		const racing: Transport = async (ops, userId) => {
			if (first) {
				first = false;
				// The lifter edits the set while the request is out.
				await box.enqueue("set", set("ob-x3", e, 60, 10));
			}
			return server(ops, userId);
		};
		const res = await box.flush(racing);
		expect(res.left).toBe(0);
		expect(res.sent).toBe(3); // session, entry, then the newer set (the stale copy is not counted)
		expect(
			asUser(me, () => sessionDetail("ob-s3")).entries[0].sets[0].reps,
		).toBe(10);
	});

	test("server errors keep ops queued; rejected ops are kept aside and can be retried", async () => {
		const box = new Outbox(new MemoryStore(), user, now);
		const s = session("ob-s4");
		const e = entry("ob-e4", s.id);
		await box.enqueue("set", set("ob-x4", e, 80, 5)); // its entry never got queued
		const failing: Transport = async (ops) => ({
			results: ops.map((o) => ({ opId: o.opId, status: "retry" as const })),
		});
		expect(await box.flush(failing)).toEqual({
			sent: 0,
			rejected: 0,
			left: 1,
			stale: [],
		});
		expect(await box.flush(server)).toEqual({
			sent: 0,
			rejected: 1,
			left: 0,
			stale: [],
		});
		const dead = await box.dead();
		expect(dead).toHaveLength(1);
		expect(dead[0].error).toBe("unknown entry");
		// Fix: the missing parents arrive, then the dead op is retried.
		await box.enqueue("session", s);
		await box.enqueue("entry", e);
		await box.flush(server);
		await box.retryDead();
		expect(await box.dead()).toHaveLength(0);
		expect(await box.flush(server)).toEqual({
			sent: 1,
			rejected: 0,
			left: 0,
			stale: [],
		});
		expect(
			asUser(me, () => sessionDetail("ob-s4")).entries[0].sets[0].weightKg,
		).toBe(80);
	});
});

describe("accounts", () => {
	test("ops carry the account; batches never mix accounts", async () => {
		let who = "a";
		const store = new MemoryStore();
		const box = new Outbox(store, () => who, now);
		await box.enqueue("session", session("acct-1"));
		who = "b";
		await box.enqueue("session", session("acct-2"));
		const sent: { ids: string[]; userId: string }[] = [];
		await box.flush(async (ops, userId) => {
			sent.push({ ids: ops.map((o) => o.row.id), userId });
			return { results: ops.map((o) => ({ opId: o.opId, status: "ok" })) };
		});
		expect(sent).toEqual([
			{ ids: ["acct-1"], userId: "a" },
			{ ids: ["acct-2"], userId: "b" },
		]);
	});

	test("nothing is queued without an account", async () => {
		const box = new Outbox(new MemoryStore(), () => null, now);
		await expect(box.enqueue("session", session("acct-3"))).rejects.toThrow();
		expect(await box.pending()).toHaveLength(0);
	});

	test("ops queued before accounts are adopted; clear forgets everything", async () => {
		const store = new MemoryStore();
		await store.put({
			opId: "legacy",
			kind: "session",
			row: session("acct-4"),
			seq: 1,
			queuedAt: now(),
		} as never);
		const box = new Outbox(store, () => "owner", now);
		expect(await box.adopt("owner")).toBe(1);
		expect((await box.pending())[0]?.userId).toBe("owner");
		await box.clear();
		expect(await box.pending()).toHaveLength(0);
		expect(await box.dead()).toHaveLength(0);
	});
});
