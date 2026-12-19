// A missed session moves after its day has passed, and extra workouts go on top of the plan:
// the same sessions, engine and clash rules, never taking the next planned session's turn.
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import { db } from "#/db/index.ts";
import { sessions } from "#/db/schema/index.ts";
import {
	defaultHealthProfile,
	type HealthProfile,
} from "#/engine/health/profile.ts";
import type { Bootstrap, ProgrammeDto } from "#/lib/api-types.ts";
import { extraPlanItem } from "#/lib/extra.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { healthToday, saveGoal } from "./health.ts";
import { liftWeekdaysFor } from "./programme.ts";
import { runningState } from "./run/plan.ts";

beforeAll(() => ensureExercises(db));
afterEach(() => setSystemTime());

const TZ = "Europe/Stockholm";
// Monday 30 November 2026, 09:00 in Stockholm.
const MON = Date.parse("2026-11-30T08:00:00Z");
const DAY = 86_400_000;
const WEEK = Date.parse("2026-11-30T00:00:00Z") / DAY;

const call = async <T = unknown>(
	u: RequestUser,
	method: string,
	path: string,
	data?: unknown,
) => {
	const res = await handleApi(
		new Request(`http://127.0.0.1:3290${path}`, {
			method,
			headers: headersFor(u),
			body: data === undefined ? undefined : JSON.stringify(data),
		}),
	);
	return {
		status: res.status,
		data: (await res.json().catch(() => null)) as T,
	};
};

const programmeOf = async (u: RequestUser) =>
	(await call<Bootstrap>(u, "GET", "/api/bootstrap")).data
		.programme as ProgrammeDto;

/** Lifting Mon/Tue/Thu/Fri from Monday 30 November (heavy legs Tue and Fri). */
async function lifter(daysPerWeek = 4) {
	setSystemTime(new Date(MON));
	const u = createTestUser();
	expect(
		(
			await call(u, "POST", "/api/programme", {
				daysPerWeek,
				rampWeeks: 3,
				monthsOff: 6,
				startDate: "2026-11-30",
				baselines: {},
			})
		).status,
	).toBe(200);
	return u;
}

function logged(
	u: RequestUser,
	at: number,
	routine: { id: string; name: string; programmeId: string | null },
	planItem: string | null = null,
) {
	const id = crypto.randomUUID();
	db.insert(sessions)
		.values({
			id,
			userId: u.id,
			routineId: routine.id,
			programmeId: routine.programmeId,
			title: routine.name,
			startedAt: at,
			endedAt: at + 3_600_000,
			tz: TZ,
			planItem,
			updatedAt: at,
			createdAt: at,
		})
		.run();
	return id;
}

type Held = { held?: true; clashes: string[]; signatures: string[] };
type Moved = { programme: ProgrammeDto; moved: boolean } & Held;
type Added = {
	programme: ProgrammeDto;
	extra: { id: string; date: string; slot: number; name: string };
	warnings: string[];
} & Held;

const move = (
	u: RequestUser,
	from: string,
	to: string,
	every = false,
	confirm?: string[],
) =>
	call<Moved>(u, "PUT", "/api/programme/schedule", {
		from,
		to,
		every,
		confirm,
	});
const addExtra = (
	u: RequestUser,
	date: string,
	slot: number,
	confirm?: string[],
) => call<Added>(u, "POST", "/api/programme/extras", { date, slot, confirm });

describe("a missed session moves after its day", () => {
	test("Monday missed: moved to Wednesday for this week only", async () => {
		const u = await lifter();
		// Wednesday morning, nothing done since Monday.
		setSystemTime(new Date(MON + 2 * DAY));
		const moved = await move(u, "2026-11-30", "2026-12-02");
		expect(moved.status).toBe(200);
		expect(moved.data.programme.schedule?.weeks).toEqual({
			"2026-11-30": [1, 2, 3, 4],
		});
		// His usual days stay; next week is untouched.
		expect(moved.data.programme.schedule?.weekdays).toEqual([0, 1, 3, 4]);
		expect(asUser(u, () => liftWeekdaysFor(WEEK + 7))).toEqual([0, 1, 3, 4]);
	});

	test("only for this week, only a missed day, only to today or later", async () => {
		const u = await lifter();
		const p = await programmeOf(u);
		// Tuesday's session done; Wednesday evening.
		logged(u, MON + DAY, p.sessions[0]);
		setSystemTime(new Date(MON + 2 * DAY + 9 * 3_600_000));
		expect((await move(u, "2026-11-30", "2026-12-05", true)).status).toBe(400);
		// Tuesday had a session: not missed.
		expect((await move(u, "2026-12-01", "2026-12-05")).status).toBe(409);
		// Not onto a past day.
		expect((await move(u, "2026-11-30", "2026-11-28")).status).toBe(400);
		expect((await move(u, "2026-11-30", "2026-12-01")).status).toBe(400);
		// A past rest day has nothing to move.
		expect((await move(u, "2026-12-02", "2026-12-05")).status).toBe(400);
	});

	test("a lifting day made up by a workout on a day off isn't missed", async () => {
		const u = await lifter();
		const p = await programmeOf(u);
		// He skipped Monday and trained Tuesday and Wednesday (a day off).
		logged(u, MON + DAY, p.sessions[0]);
		logged(u, MON + 2 * DAY, p.sessions[1]);
		setSystemTime(new Date(MON + 3 * DAY));
		expect((await move(u, "2026-11-30", "2026-12-05")).status).toBe(400);
	});
});

describe("extra workouts", () => {
	test("one of the week's sessions, on top: the next planned one keeps its turn", async () => {
		const u = await lifter();
		const before = await programmeOf(u);
		const upper = before.sessions[0];
		const added = await addExtra(u, "2026-11-30", 1);
		expect(added.status).toBe(200);
		expect(added.data.programme.extras).toEqual([
			{
				id: added.data.extra.id,
				date: "2026-11-30",
				slot: 1,
				name: upper.name,
				routineId: upper.id,
				doneSessionId: null,
			},
		]);
		// One a day.
		expect((await addExtra(u, "2026-11-30", 2)).status).toBe(409);

		const sid = logged(u, MON, upper, extraPlanItem(added.data.extra.id));
		const after = await programmeOf(u);
		expect(after.sessions[0].doneSessionId).toBeNull();
		expect(after.extras?.[0].doneSessionId).toBe(sid);
		expect(after.recent?.[0]).toMatchObject({ id: sid, extra: true });
		// Done: it stays.
		expect(
			(await call(u, "DELETE", `/api/programme/extras/${added.data.extra.id}`))
				.status,
		).toBe(409);
	});

	test("today or later this week; a planned one can be taken back", async () => {
		const u = await lifter();
		setSystemTime(new Date(MON + DAY));
		expect((await addExtra(u, "2026-11-30", 1)).status).toBe(400);
		expect((await addExtra(u, "2026-12-07", 1)).status).toBe(400);
		expect((await addExtra(u, "2026-12-03", 9)).status).toBe(400);
		const added = await addExtra(u, "2026-12-03", 2);
		expect(added.status).toBe(200);
		const removed = await call<{ programme: ProgrammeDto }>(
			u,
			"DELETE",
			`/api/programme/extras/${added.data.extra.id}`,
		);
		expect(removed.status).toBe(200);
		expect(removed.data.programme.extras).toEqual([]);
	});

	test("the run plan sees it: heavy legs the day after a long run is held", async () => {
		const u = await lifter();
		await call(u, "PUT", "/api/settings/ui", { running: false });
		await call(u, "POST", "/api/running/plan", {
			goal: "10k",
			startDate: "2026-11-30",
			startPhase: "continuous",
			ready: true,
		});
		const long = asUser(u, () => runningState(MON))
			.week?.days.flatMap((d) => d.items)
			.flatMap((i) =>
				i.kind === "run" && i.run.type === "long" ? [i.run] : [],
			)[0];
		if (!long) throw new Error("no long run");
		expect(
			(
				await call(u, "POST", `/api/running/planned/${long.key}/move`, {
					date: "2026-12-05",
				})
			).status,
		).toBe(200);
		// Lower 1 (heavy legs) on Sunday, the day after the long run.
		const held = await addExtra(u, "2026-12-06", 2);
		expect(held.status).toBe(409);
		expect(held.data.held).toBe(true);
		expect(held.data.signatures).toContainEqual(
			expect.stringMatching(/^hard_before_heavy:/),
		);
		expect((await programmeOf(u)).extras).toEqual([]);
		const confirmed = await addExtra(u, "2026-12-06", 2, held.data.signatures);
		expect(confirmed.status).toBe(200);
		expect(confirmed.data.warnings.length).toBeGreaterThan(0);
		const sunday = asUser(u, () => runningState(MON)).week?.days.find(
			(d) => d.day === WEEK + 6,
		);
		expect(sunday?.items).toContainEqual({
			kind: "lift",
			lift: expect.objectContaining({ heavyLower: true, done: false }),
		});
	});
});

/** The second user's answers: lifts Mon/Wed/Fri/Sat. */
function health(over: Partial<HealthProfile> = {}) {
	const p = defaultHealthProfile(MON);
	const { onboardedAt: _o, ...rest } = {
		...p,
		days: [0, 2, 4, 5] as HealthProfile["days"],
		minutes: 45 as const,
		tz: TZ,
		...over,
	};
	const { at: _a, ...screen } = rest.screen;
	return { ...rest, screen };
}

describe("extra sessions in a health week", () => {
	test("added on top, kept on its day, next up only on that day", async () => {
		const u = createTestUser();
		setSystemTime(new Date(MON));
		asUser(u, () => saveGoal({ goal: "health", health: health() }, MON));
		const h = asUser(u, () => healthToday(MON));
		if (!h) throw new Error("no health state");
		const strengthDays = h.queue
			.filter((q) => q.kind === "strength")
			.map((q) => q.day);
		// Never a second strength session on a day.
		expect(
			(
				await call(u, "POST", "/api/week/items", {
					kind: "strength",
					day: strengthDays[0],
				})
			).status,
		).toBe(409);
		const free = [1, 2, 3, 4, 5, 6].find(
			(d) => !strengthDays.some((x) => x === d),
		);
		const added = await call<{ id: string; label: string }>(
			u,
			"POST",
			"/api/week/items",
			{ kind: "strength", day: free },
		);
		expect(added.status).toBe(200);
		expect(added.data.id).toBe("S-X1");
		const mob = await call(u, "POST", "/api/week/items", {
			kind: "mobility",
			day: 6,
		});
		expect(mob.status).toBe(200);
		const after = asUser(u, () => healthToday(MON));
		const extra = after?.queue.find((q) => q.id === "S-X1");
		expect(extra).toMatchObject({ extra: true, day: free, done: false });
		// Built like her planned sessions.
		expect(after?.sessions["S-X1"]?.full.exercises.length).toBeGreaterThan(0);
		// Next up stays her planned session.
		expect(after?.nextUp).toBe(h.nextUp);
		// Missed sessions reshuffled onto Friday: strength there is taken, as Today shows it.
		const fri = asUser(u, () => healthToday(MON + 4 * DAY));
		const moved = fri?.queue.find(
			(q) => q.kind === "strength" && !q.extra && !q.dropped && q.day >= 4,
		);
		if (!moved) throw new Error("no strength left");
		setSystemTime(new Date(MON + 4 * DAY));
		expect(
			(
				await call(u, "POST", "/api/week/items", {
					kind: "strength",
					day: moved.day,
				})
			).status,
		).toBe(409);
		// Not onto a past day; a planned one can be taken back.
		setSystemTime(new Date(MON + DAY));
		expect(
			(await call(u, "POST", "/api/week/items", { kind: "aerobic", day: 0 }))
				.status,
		).toBe(400);
		expect((await call(u, "DELETE", "/api/week/items/MX1")).status).toBe(200);
		expect((await call(u, "DELETE", "/api/week/items/S-A")).status).toBe(404);
	});
});
