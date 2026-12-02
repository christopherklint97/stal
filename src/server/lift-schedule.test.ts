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
import { liftWeekdaysFor } from "./programme.ts";
import { runningState } from "./run/plan.ts";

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
		const moved = await call<{ programme: ProgrammeDto; warnings: string[] }>(
			u,
			"PUT",
			"/api/programme/schedule",
			{ from: "2026-12-03", to: "2026-12-05", every: false },
		);
		expect(moved.status).toBe(200);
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
		expect(every.data.programme.schedule).toEqual({
			weekdays: [0, 1, 5, 6],
			fixed: true,
			weeks: {},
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
