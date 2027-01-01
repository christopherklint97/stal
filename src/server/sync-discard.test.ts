// The app lets go of an old workout nobody began. It may never cost a workout that was done on
// another device, whichever of the two reaches the server first.
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { sessions, setLogs } from "#/db/schema/index.ts";
import { defaultHealthProfile } from "#/engine/health/profile.ts";
import type { ActiveSession } from "#/lib/api-types.ts";
import { uuidv7 } from "#/lib/ids.ts";
import type { SyncOp } from "#/lib/sync-ops.ts";
import {
	type Change,
	discardSession,
	finishSession,
	letGo,
	startPlanned,
	toggleComplete,
	updateSet,
} from "#/lib/workout.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { healthToday, saveGoal } from "./health.ts";
import { activeSession } from "./history.ts";
import { applyOps } from "./sync.ts";

beforeAll(() => ensureExercises(db));

const MON = Date.parse("2026-11-30T08:00:00Z");
const MIN = 60_000;
const NEXT = MON + 86_400_000;

const ops = (changes: Change[]) =>
	changes.map((c) => ({ opId: uuidv7(), ...c })) as SyncOp[];
const send = (u: RequestUser, list: SyncOp[]) =>
	asUser(u, () => applyOps(list));

/** Two devices with the same workout open, nothing done in it. */
function open() {
	const u = createTestUser();
	const { onboardedAt: _o, ...rest } = defaultHealthProfile(MON);
	const { at: _a, ...screen } = rest.screen;
	const a = asUser(u, () => {
		saveGoal({ goal: "health", health: { ...rest, screen } }, MON);
		const h = healthToday(MON);
		const item = h?.queue.find((q) => q.kind === "strength");
		const plan = item && h?.sessions[item.id]?.full;
		if (!item || !plan) throw new Error("no plan");
		const step = startPlanned(
			{ now: MON, tz: "Europe/Stockholm" },
			{ plan, title: "S", planItem: item.id, checkin: null },
		);
		applyOps(ops(step.changes));
		return step.state;
	});
	const b = asUser(u, () => activeSession());
	if (!b) throw new Error("not open on the server");
	return { u, a, b };
}

/** Every set done on a device, and the finish, as the ops it queues. */
function done(s: ActiveSession) {
	let state = s;
	const sets: SyncOp[] = [];
	for (const [i, x] of s.sets.entries()) {
		const at = MON + (i + 1) * MIN;
		const typed = updateSet(state, x.id, { reps: 12 }, at);
		const ticked = toggleComplete(typed.state, x.id, at);
		state = ticked.state;
		sets.push(...ops([...typed.changes, ...ticked.changes]));
	}
	return { sets, finish: ops(finishSession(state, MON + 40 * MIN).changes) };
}

const row = (id: string) =>
	db.select().from(sessions).where(eq(sessions.id, id)).get();
const liveSets = (id: string) =>
	db
		.select()
		.from(setLogs)
		.where(eq(setLogs.sessionId, id))
		.all()
		.filter((s) => s.completedAt != null && s.deletedAt == null).length;
const auto = (s: ActiveSession) => ops(discardSession(s, NEXT, true).changes);

describe("the app's own discard", () => {
	test("deletes a workout nobody began, and a retry changes nothing", () => {
		const { u, a } = open();
		expect(asUser(u, () => letGo(a, activeSession(), NEXT))).toBe("discard");
		const list = auto(a);
		send(u, list);
		expect(row(a.session.id)?.deletedAt).toBe(NEXT);
		send(u, list);
		expect(row(a.session.id)?.deletedAt).toBe(NEXT);
		expect(asUser(u, () => activeSession())).toBeNull();
	});

	test("is refused when the other device finished it", () => {
		const { u, a, b } = open();
		const { sets, finish } = done(b);
		send(u, [...sets, ...finish]);
		// A fresh copy says so too: the server has nothing open.
		expect(asUser(u, () => letGo(a, activeSession(), NEXT))).toEqual({
			open: null,
		});
		expect(send(u, auto(a))[0]).toMatchObject({ status: "ok", stale: true });
		expect(row(a.session.id)).toMatchObject({
			deletedAt: null,
			endedAt: MON + 40 * MIN,
		});
		expect(liveSets(a.session.id)).toBe(b.sets.length);
	});

	test("is refused with one set done, a value typed, or a note", () => {
		const note = (b: ActiveSession) =>
			ops([
				{
					kind: "session",
					row: { ...b.session, notes: "Trött", updatedAt: MON + MIN },
				},
			]);
		const tick = (b: ActiveSession) =>
			ops(toggleComplete(b, b.sets[0]?.id ?? "", MON + MIN).changes);
		const type = (b: ActiveSession) =>
			ops(updateSet(b, b.sets[0]?.id ?? "", { reps: 12 }, MON + MIN).changes);
		for (const act of [tick, type, note]) {
			const { u, a, b } = open();
			send(u, act(b));
			expect(send(u, auto(a))[0]).toMatchObject({ stale: true });
			expect(row(a.session.id)?.deletedAt).toBeNull();
		}
	});

	test("is undone when the other device was offline and syncs afterwards", () => {
		// All at once, set by set, or the finish before the sets.
		for (const order of ["batch", "parts", "finish first"] as const) {
			const { u, a, b } = open();
			const { sets, finish } = done(b);
			send(u, auto(a));
			expect(row(a.session.id)?.deletedAt).toBe(NEXT);
			if (order === "batch") send(u, [...sets, ...finish]);
			else if (order === "parts") {
				for (const op of sets) send(u, [op]);
				expect(asUser(u, () => activeSession())?.session.id).toBe(a.session.id);
				send(u, finish);
			} else send(u, [...finish, ...sets]);
			expect(row(a.session.id)).toMatchObject({
				deletedAt: null,
				endedAt: MON + 40 * MIN,
			});
			expect(liveSets(a.session.id)).toBe(b.sets.length);
			// And the first device's discard, sent again, can't take it.
			send(u, auto(a));
			expect(row(a.session.id)?.deletedAt).toBeNull();
		}
	});
});

describe("a discard chosen by hand", () => {
	test("deletes a workout with sets in it, and later sets don't bring it back", () => {
		const { u, a, b } = open();
		const { sets, finish } = done(b);
		send(u, sets.slice(0, 1));
		send(u, ops(discardSession(a, NEXT).changes));
		expect(row(a.session.id)?.deletedAt).toBe(NEXT);
		send(u, [...sets, ...finish]);
		expect(row(a.session.id)?.deletedAt).toBe(NEXT);
	});

	test("counts over the app's own, also when it arrives after", () => {
		const { u, a, b } = open();
		const { sets } = done(b);
		send(u, auto(a));
		send(u, ops(discardSession(b, MON + 50 * MIN).changes));
		send(u, sets);
		expect(row(a.session.id)?.deletedAt).not.toBeNull();
	});
});
