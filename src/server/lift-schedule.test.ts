// The programme's lifting days: Today's done/rest states and week strip read them, a move from
// the strip changes them, and the run plan schedules around them.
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
import type { Bootstrap, ProgrammeDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "./api.ts";
import type { RequestUser } from "./context.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { changeDaysPerWeek, liftWeekdaysFor } from "./programme.ts";
import { activeRunPlan, hardClashes, runningState } from "./run/plan.ts";

beforeAll(() => ensureExercises(db));
afterEach(() => setSystemTime());

const TZ = "Europe/Stockholm";
// Wednesday 2 December 2026, 13:00 in Stockholm (the owner's first session).
const WED = Date.parse("2026-12-02T12:00:00Z");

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

/** 4 days a week from Wednesday, with Upper 1 done at 13:00 that day. */
async function owner() {
	setSystemTime(new Date(WED));
	const u = createTestUser();
	expect(
		(
			await call(u, "POST", "/api/programme", {
				daysPerWeek: 4,
				rampWeeks: 3,
				monthsOff: 6,
				startDate: "2026-12-02",
				baselines: {},
			})
		).status,
	).toBe(200);
	const first = (await programmeOf(u)).sessions[0];
	db.insert(sessions)
		.values({
			id: crypto.randomUUID(),
			userId: u.id,
			routineId: first.id,
			title: first.name,
			startedAt: WED - 3_600_000,
			endedAt: WED - 600_000,
			tz: TZ,
			updatedAt: WED,
			createdAt: WED,
		})
		.run();
	return { u, first };
}

describe("the programme's lifting days", () => {
	test("default days for his days a week, and today's session done with its day", async () => {
		const { u, first } = await owner();
		const p = await programmeOf(u);
		expect(p.schedule).toEqual({
			weekdays: [0, 1, 3, 4],
			fixed: false,
			weeks: {},
		});
		expect(p.sessions.find((s) => s.id === first.id)?.doneOn).toBe(
			"2026-12-02",
		);
		expect(p.recent).toEqual([
			expect.objectContaining({
				title: first.name,
				date: "2026-12-02",
				minutes: 50,
			}),
		]);
	});

	test("moving a session this week only, then every week", async () => {
		const { u } = await owner();
		const moved = await call<Moved>(u, "PUT", "/api/programme/schedule", {
			from: "2026-12-03",
			to: "2026-12-05",
			every: false,
		});
		expect(moved.status).toBe(200);
		expect(moved.data.moved).toBe(true);
		expect(moved.data.warnings).toEqual([]);
		expect(moved.data.programme.schedule).toEqual({
			weekdays: [0, 1, 3, 4],
			fixed: false,
			weeks: { "2026-11-30": [0, 1, 4, 5] },
		});
		const week = Date.parse("2026-11-30T00:00:00Z") / 86_400_000;
		expect(asUser(u, () => liftWeekdaysFor(week))).toEqual([0, 1, 4, 5]);
		expect(asUser(u, () => liftWeekdaysFor(week + 7))).toEqual([0, 1, 3, 4]);

		const every = await call<{ programme: ProgrammeDto }>(
			u,
			"PUT",
			"/api/programme/schedule",
			{ from: "2026-12-04", to: "2026-12-06", every: true },
		);
		expect(every.status).toBe(200);
		// The every-week move is made on his standing days; this week keeps its one-off move.
		expect(every.data.programme.schedule).toEqual({
			weekdays: [0, 1, 3, 6],
			fixed: true,
			weeks: { "2026-11-30": [0, 1, 5, 6] },
		});
	});

	test("a move must be a lifting day to a free day, this week from today on", async () => {
		const { u } = await owner();
		const move = (from: string, to: string) =>
			call(u, "PUT", "/api/programme/schedule", { from, to, every: false });
		// Saturday has no session; Friday already has one.
		expect((await move("2026-12-05", "2026-12-06")).status).toBe(400);
		expect((await move("2026-12-03", "2026-12-04")).status).toBe(400);
		// Monday is gone; next week isn't this week.
		expect((await move("2026-11-30", "2026-12-05")).status).toBe(400);
		expect((await move("2026-12-03", "2026-12-08")).status).toBe(400);
		// Not onto the day he already trained.
		expect((await move("2026-12-03", "2026-12-02")).status).toBe(409);
	});

	test("the run plan schedules its runs around his moved lifting days", async () => {
		const { u } = await owner();
		expect(
			(
				await call(u, "POST", "/api/running/plan", {
					goal: "5k",
					startDate: "2026-12-02",
					ready: true,
				})
			).status,
		).toBe(200);
		await call(u, "PUT", "/api/programme/schedule", {
			from: "2026-12-03",
			to: "2026-12-05",
			every: false,
		});
		const week = asUser(u, () => runningState(WED)).week;
		const liftDays = (week?.days ?? [])
			.filter((d) => d.items.some((i) => i.kind === "lift"))
			.map((d) => d.day - (week?.start ?? 0));
		// Wednesday (done), Friday and the moved Saturday.
		expect(liftDays).toEqual([2, 4, 5]);
		// Lift before run on any shared day, and no hard rule broken.
		for (const d of week?.days ?? []) {
			const kinds = d.items.map((i) => i.kind);
			if (kinds.includes("run") && kinds.includes("lift"))
				expect(kinds.indexOf("lift")).toBeLessThan(kinds.indexOf("run"));
		}
		expect(week?.collisions.filter((c) => c.severity === "hard")).toEqual([]);
	});
});

type Moved = { programme: ProgrammeDto; moved: boolean; warnings: string[] };

// Monday 30 November 2026, 09:00 in Stockholm: a whole week ahead.
const MON = Date.parse("2026-11-30T08:00:00Z");
const WEEK = Date.parse("2026-11-30T00:00:00Z") / 86_400_000;

async function mondayLifter(daysPerWeek: number) {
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

type Held = {
	error: string;
	held: true;
	clashes: string[];
	signatures: string[];
};

const moveDay = (
	u: RequestUser,
	from: string,
	to: string,
	every: boolean,
	confirm?: string[],
) =>
	call<Moved & Held>(u, "PUT", "/api/programme/schedule", {
		from,
		to,
		every,
		confirm,
	});

describe("every week starts from his standing days", () => {
	test("Mon→Tue this week only, then Thu→Fri every week: standing Mon/Wed/Fri", async () => {
		const u = await mondayLifter(3);
		// His standing days Mon/Wed/Thu (the default is Mon/Wed/Fri).
		await moveDay(u, "2026-12-04", "2026-12-03", true);
		expect((await programmeOf(u)).schedule?.weekdays).toEqual([0, 2, 3]);
		await moveDay(u, "2026-11-30", "2026-12-01", false);
		const every = await moveDay(u, "2026-12-03", "2026-12-04", true);
		expect(every.status).toBe(200);
		// Monday stays standing; this week keeps its one-off Tuesday on top.
		expect(every.data.programme.schedule).toEqual({
			weekdays: [0, 2, 4],
			fixed: true,
			weeks: { "2026-11-30": [1, 2, 4] },
		});
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([1, 2, 4]);
		expect(asUser(u, () => liftWeekdaysFor(WEEK + 7))).toEqual([0, 2, 4]);
	});

	test("a day moved only this week can't move every week", async () => {
		const u = await mondayLifter(3);
		await moveDay(u, "2026-11-30", "2026-12-01", false);
		const every = await moveDay(u, "2026-12-01", "2026-12-05", true);
		expect(every.status).toBe(400);
		expect(every.data.error).toMatch(/only moved this week/);
		expect((await moveDay(u, "2026-12-01", "2026-12-05", false)).status).toBe(
			200,
		);
		expect((await programmeOf(u)).schedule?.weekdays).toEqual([0, 2, 4]);
	});

	test("nor onto a day that is a lifting day in his usual week", async () => {
		const u = await mondayLifter(3);
		// Standing Mon/Wed/Fri; this week Monday's session is on Tuesday.
		await moveDay(u, "2026-11-30", "2026-12-01", false);
		const every = await moveDay(u, "2026-12-02", "2026-11-30", true);
		expect(every.status).toBe(400);
		expect(every.data.error).toMatch(/already a lifting day/);
	});
});

describe("the programme owns the lifting days", () => {
	test("the run plan's days and settings don't change them", async () => {
		const u = await mondayLifter(4);
		await call(u, "POST", "/api/running/plan", {
			goal: "5k",
			startDate: "2026-11-30",
			liftWeekdays: [0, 1, 2, 3],
			ready: true,
		});
		await call(u, "PUT", "/api/running/settings", {
			liftWeekdays: [2, 3, 5, 6],
		});
		expect((await programmeOf(u)).schedule).toEqual({
			weekdays: [0, 1, 3, 4],
			fixed: false,
			weeks: {},
		});
		const plan = asUser(u, () => activeRunPlan());
		expect(plan?.config.liftWeekdays).toEqual([0, 1, 2, 3]);
		const week = asUser(u, () => runningState(MON)).week;
		expect(
			(week?.days ?? [])
				.filter((d) => d.items.some((i) => i.kind === "lift"))
				.map((d) => d.day - WEEK),
		).toEqual([0, 1, 3, 4]);
	});

	test("a new days-a-week count fits his days; this week keeps its own", async () => {
		const u = await mondayLifter(4);
		await moveDay(u, "2026-12-04", "2026-12-05", true);
		asUser(u, () => changeDaysPerWeek(3));
		const p = await programmeOf(u);
		expect(p.daysPerWeek).toBe(3);
		// Mon/Tue/Thu/Sat to three days: no silent fall back to the default Mon/Wed/Fri.
		expect(p.schedule?.weekdays).toEqual([0, 1, 3]);
		expect(p.schedule?.fixed).toBe(true);
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([0, 1, 3, 5]);
		expect(asUser(u, () => liftWeekdaysFor(WEEK + 7))).toEqual([0, 1, 3]);
	});
});

describe("a new programme keeps his days", () => {
	const start = (u: RequestUser, daysPerWeek: number) =>
		call(u, "POST", "/api/programme", {
			daysPerWeek,
			rampWeeks: 3,
			monthsOff: 6,
			startDate: "2026-11-30",
			baselines: {},
		});

	test("the same days a week: his days as they are; another count: fitted", async () => {
		const u = await mondayLifter(4);
		await moveDay(u, "2026-12-04", "2026-12-05", true);
		expect((await start(u, 4)).status).toBe(200);
		expect((await programmeOf(u)).schedule).toEqual({
			weekdays: [0, 1, 3, 5],
			fixed: true,
			weeks: {},
		});
		expect((await start(u, 3)).status).toBe(200);
		expect((await programmeOf(u)).schedule?.weekdays).toEqual([0, 1, 3]);
	});

	test("without days of his own: the default for the new count", async () => {
		const u = await mondayLifter(4);
		expect((await start(u, 3)).status).toBe(200);
		expect((await programmeOf(u)).schedule).toEqual({
			weekdays: [0, 2, 4],
			fixed: false,
			weeks: {},
		});
	});
});

describe("a move is checked against the run plan", () => {
	/** 4 lifting days (heavy legs Tue and Fri), a 10k plan with its long run on Saturday. */
	async function lifterRunner() {
		const u = await mondayLifter(4);
		// "Show running" off: the run plan's rules still hold.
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
		expect(long?.day).toBe(WEEK + 5);
		return { u, long: long as NonNullable<typeof long> };
	}
	const pin = (u: RequestUser, key: string, date: string) =>
		call(u, "POST", `/api/running/planned/${key}/move`, { date });

	test("a move the scheduler can solve: saved, the run placed around it", async () => {
		const { u } = await lifterRunner();
		const moved = await moveDay(u, "2026-12-04", "2026-12-06", false);
		expect(moved.data).toMatchObject({ moved: true, warnings: [] });
		expect(asUser(u, () => hardClashes(MON))).toEqual([]);
	});

	test("heavy legs the day after a run kept on its day: held until he confirms", async () => {
		const { u, long } = await lifterRunner();
		expect((await pin(u, long.key, "2026-12-05")).status).toBe(200);
		const held = await moveDay(u, "2026-12-04", "2026-12-06", false);
		// A 409, so an older app shows an error rather than a move that didn't happen.
		expect(held.status).toBe(409);
		expect(held.data.held).toBe(true);
		expect(held.data.clashes).toHaveLength(1);
		expect(held.data.signatures).toEqual([
			expect.stringMatching(/^hard_before_heavy:/),
		]);
		// Nothing saved.
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([0, 1, 3, 4]);
		const confirmed = await moveDay(
			u,
			"2026-12-04",
			"2026-12-06",
			false,
			held.data.signatures,
		);
		expect(confirmed.status).toBe(200);
		expect(confirmed.data.moved).toBe(true);
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([0, 1, 3, 6]);
	});

	test("no day off is a hard clash too: held, with every clash listed", async () => {
		const { u, long } = await lifterRunner();
		// His runs on Wednesday (the long run), Friday and Saturday; the only free day is
		// Sunday, and no run is hard the day before it.
		const runs = (asUser(u, () => runningState(MON)).week?.days ?? [])
			.flatMap((d) => d.items)
			.flatMap((i) => (i.kind === "run" ? [i.run] : []));
		const [mon, wed] = runs.filter((r) => r.key !== long.key);
		expect([mon.day, wed.day]).toEqual([WEEK, WEEK + 2]);
		for (const [key, date] of [
			[long.key, "2026-12-06"],
			[wed.key, "2026-12-05"],
			[long.key, "2026-12-02"],
			[mon.key, "2026-12-04"],
		])
			expect((await pin(u, key, date)).status).toBe(200);
		const held = await moveDay(u, "2026-12-04", "2026-12-06", false);
		// The clash has no run in it (runKey null): it holds all the same.
		expect(held.status).toBe(409);
		expect(held.data.signatures).toEqual([
			expect.stringMatching(/^no_rest_day:\d+:null$/),
		]);
		expect(held.data.clashes).toHaveLength(1);
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([0, 1, 3, 4]);
	});

	test("a confirm counts only for the clashes he was shown", async () => {
		const { u, long } = await lifterRunner();
		await pin(u, long.key, "2026-12-05");
		const held = await moveDay(u, "2026-12-04", "2026-12-06", false);
		// Confirmed against another list (the week changed since): held again, with the list.
		const stale = await moveDay(u, "2026-12-04", "2026-12-06", false, [
			"no_rest_day:20792:null",
		]);
		expect(stale.status).toBe(409);
		expect(stale.data.signatures).toEqual(held.data.signatures);
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([0, 1, 3, 4]);
	});

	test("only the clashes the move creates are reported", async () => {
		const { u, long } = await lifterRunner();
		// His long run on Thursday, the day before heavy legs: a clash already there.
		expect((await pin(u, long.key, "2026-12-03")).status).toBe(200);
		expect(asUser(u, () => hardClashes(MON))).not.toEqual([]);
		const moved = await moveDay(u, "2026-11-30", "2026-12-02", false);
		expect(moved.status).toBe(200);
		expect(moved.data).toMatchObject({ moved: true, warnings: [] });
		expect(asUser(u, () => liftWeekdaysFor(WEEK))).toEqual([1, 2, 3, 4]);
	});
});
