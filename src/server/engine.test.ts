// Server side of the engine: bootstrap data, drafts apply/reject, deloads, next block, days.
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { exercises, routineExercises } from "#/db/schema/index.ts";
import type { Bootstrap, ProgrammeDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { addWorkouts } from "#/test/workouts.ts";
import { handleApi } from "./api.ts";
import type { DraftDto } from "./drafts.ts";
import { liftStates } from "./engine.ts";
import { ensureExercises } from "./exercise-seed.ts";

const user = createTestUser();

const call = async <T = unknown>(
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
	};
};

const OHP = "Standing_Military_Press";

beforeAll(async () => {
	await ensureExercises(db);
	db.update(exercises)
		.set({ archived: false })
		.where(eq(exercises.id, OHP))
		.run();
});

async function newProgramme(days = 4): Promise<ProgrammeDto> {
	await call("POST", "/api/programme", {
		daysPerWeek: days,
		rampWeeks: 2,
		monthsOff: 3,
		startDate: "2026-11-30",
		baselines: { ohp: { weightKg: 50, reps: 5 } },
	});
	return (await call<Bootstrap>("GET", "/api/bootstrap")).data
		.programme as ProgrammeDto;
}

describe("engine endpoints", () => {
	test("bootstrap carries lift states, engine state and planned-vs-actual", async () => {
		const p = await newProgramme();
		const boot = (await call<Bootstrap>("GET", "/api/bootstrap")).data;
		expect(boot.liftStates).toBeDefined();
		expect(boot.engine).toMatchObject({ coach: { enabled: false } });
		expect(boot.engine.deload).toHaveProperty("recommend");
		expect(p.currentWeek).toBe(1);
		expect(p.progress[0]).toMatchObject({
			week: 1,
			plannedSessions: 4,
			doneSessions: 0,
		});
		expect(p.blockAvailable).toBe(false);
	});

	test("an engine draft applies to every remaining session except deload weeks", async () => {
		const p = await newProgramme();
		const created = await call<DraftDto>("POST", "/api/drafts", {
			payload: {
				kind: "tweak_exercise",
				exerciseId: OHP,
				changes: { repMin: 6, repMax: 10 },
			},
			rationale: "Plateau fix",
		});
		expect(created.data.status).toBe("pending");
		const applied = await call<DraftDto>(
			"POST",
			`/api/drafts/${created.data.id}/apply`,
		);
		expect(applied.data.status).toBe("applied");
		const deloadWeek = p.weeks.find((w) => w.phase === "deload")?.week;
		const rows = p.sessions.flatMap((s) =>
			s.exercises
				.filter((e) => e.exerciseId === OHP)
				.map((e) => ({ week: s.week, id: e.id })),
		);
		expect(rows.length).toBeGreaterThan(0);
		for (const r of rows) {
			const now = db
				.select()
				.from(routineExercises)
				.where(eq(routineExercises.id, r.id))
				.get();
			expect(now?.repMax).toBe(
				r.week === deloadWeek
					? p.sessions.flatMap((s) => s.exercises).find((e) => e.id === r.id)
							?.repMax
					: 10,
			);
		}
		expect(
			(await call("POST", `/api/drafts/${created.data.id}/apply`)).status,
		).toBe(409);
	});

	test("blocked drafts can't be applied; pending ones can be rejected", async () => {
		await newProgramme();
		const bad = await call<DraftDto>("POST", "/api/drafts", {
			payload: {
				kind: "tweak_exercise",
				exerciseId: OHP,
				changes: { sets: 9 },
			},
		});
		expect(bad.data.status).toBe("blocked");
		expect(
			(await call("POST", `/api/drafts/${bad.data.id}/apply`)).status,
		).toBe(409);
		const ok = await call<DraftDto>("POST", "/api/drafts", {
			payload: {
				kind: "tweak_exercise",
				exerciseId: OHP,
				changes: { sets: 2 },
			},
		});
		expect(
			(await call<DraftDto>("POST", `/api/drafts/${ok.data.id}/reject`)).data
				.status,
		).toBe("rejected");
	});

	test("days per week rebuilds the weeks after this one", async () => {
		const p = await newProgramme(4);
		const d = await call<DraftDto>("POST", "/api/drafts", {
			payload: { kind: "days_per_week", days: 3 },
		});
		expect(d.data.status).toBe("pending");
		await call("POST", `/api/drafts/${d.data.id}/apply`);
		const after = (await call<Bootstrap>("GET", "/api/bootstrap")).data
			.programme as ProgrammeDto;
		expect(after.daysPerWeek).toBe(3);
		expect(after.sessions.filter((s) => s.week === 1)).toHaveLength(4);
		expect(after.sessions.filter((s) => s.week === 2)).toHaveLength(3);
		expect(after.weeks.map((w) => w.phase)).toEqual(
			p.weeks.map((w) => w.phase),
		);
	});

	test("no deload to apply without agreeing signals; dismiss is fine", async () => {
		await newProgramme();
		expect(
			(await call("POST", "/api/programme/deload", { action: "apply" })).status,
		).toBe(409);
		expect(
			(await call("POST", "/api/programme/deload", { action: "dismiss" }))
				.status,
		).toBe(200);
	});

	test("next block only once the last week is under way", async () => {
		await newProgramme();
		expect(
			(await call("POST", "/api/programme/next-block", { weeks: 5 })).status,
		).toBe(409);
	});

	test("weekly volume needs a sane range", async () => {
		expect((await call("GET", "/api/volume?from=10&to=5")).status).toBe(400);
		const now = Date.now();
		const v = await call<{ groups: { group: string }[] }>(
			"GET",
			`/api/volume?from=${now - 86_400_000}&to=${now}`,
		);
		expect(v.data.groups.map((g) => g.group)).toContain("chest");
	});
});

describe("per-user engine inputs", () => {
	test("an exercise one user hid is archived for their drafts only", async () => {
		const other = createTestUser();
		const CURL = "Dumbbell_Bicep_Curl";
		const draft = (as: typeof user) =>
			handleApi(
				new Request("http://127.0.0.1:3290/api/drafts", {
					method: "POST",
					headers: headersFor(as),
					body: JSON.stringify({
						payload: {
							kind: "new_routine",
							name: "Arms",
							exercises: [{ exerciseId: CURL, sets: 3, repMin: 8, repMax: 12 }],
						},
					}),
				}),
			).then((r) => r.json() as Promise<DraftDto>);
		const hidden = await handleApi(
			new Request(`http://127.0.0.1:3290/api/exercises/${CURL}/archive`, {
				method: "POST",
				headers: headersFor(other),
				body: JSON.stringify({ archived: true }),
			}),
		);
		expect(hidden.status).toBe(200);
		const codes = async (as: typeof user) =>
			(await draft(as)).validation.violations.map((v) => v.code);
		expect(await codes(other)).toContain("archived_exercise");
		expect(await codes(user)).not.toContain("archived_exercise");
	});
});

test("a workout in progress isn't part of a lift's history until it is finished", () => {
	const set = (kg: number) => [{ kg, reps: 5, rir: 2 }];
	const counted = asUser(createTestUser(), () => {
		addWorkouts([
			{
				at: Date.parse("2026-12-01T17:00:00Z"),
				exercises: [{ id: OHP, sets: set(40) }],
			},
			{
				at: Date.parse("2026-12-03T17:00:00Z"),
				finished: false,
				exercises: [{ id: OHP, sets: set(60) }],
			},
		]);
		return liftStates()[OHP].exposures.map((e) => e.sets[0].kg);
	});
	expect(counted).toEqual([40]);
});
