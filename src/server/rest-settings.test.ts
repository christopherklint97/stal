// The rest settings reach the whole programme, not only its ramp-in weeks, and keep doing so
// when they change again.
import { beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { routineExercises } from "#/db/schema/index.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { ensureExercises } from "./exercise-seed.ts";
import {
	activeProgramme,
	createProgramme,
	saveGymSettings,
} from "./programme.ts";

beforeAll(() => ensureExercises(db));

const save = (main: number, secondary: number, accessory: number) =>
	saveGymSettings({
		...DEFAULT_SETTINGS,
		rest: { main, secondary, accessory },
	});

/** The different rests per role in the ramp-in weeks and in the weeks after them. */
function rests() {
	const p = activeProgramme();
	const ramp = new Set(
		p?.weeks.filter((w) => w.phase === "ramp_in").map((w) => w.week),
	);
	const of = (inRamp: boolean, role: string) => [
		...new Set(
			p?.sessions
				.filter((s) => ramp.has(s.week ?? 0) === inRamp)
				.flatMap((s) => s.exercises)
				.filter((e) => e.role === role)
				.map((e) => e.restSeconds),
		),
	];
	return {
		ramp: { main: of(true, "main"), secondary: of(true, "secondary") },
		later: {
			main: of(false, "main"),
			secondary: of(false, "secondary"),
			accessory: of(false, "accessory").sort((a, b) => a - b),
		},
	};
}

test("a changed rest setting reaches every phase of the stored programme, again and again", () => {
	asUser(createTestUser(), () => {
		createProgramme({
			daysPerWeek: 4,
			rampWeeks: 3,
			monthsOff: 6,
			startDate: "2026-12-07",
			baselines: {},
		});
		save(200, 80, 50);
		expect(rests()).toEqual({
			ramp: { main: [120], secondary: [80] },
			later: { main: [200], secondary: [80], accessory: [50, 80] },
		});
		save(100, 170, 70);
		expect(rests()).toEqual({
			ramp: { main: [100], secondary: [90] },
			later: { main: [100], secondary: [170], accessory: [70, 170] },
		});
		// One exercise's rest set by hand stays when the settings change.
		const last = activeProgramme()?.sessions.at(-1)?.exercises[0];
		db.update(routineExercises)
			.set({ restSeconds: 260 })
			.where(eq(routineExercises.id, last?.id ?? ""))
			.run();
		save(110, 170, 70);
		expect(activeProgramme()?.sessions.at(-1)?.exercises[0].restSeconds).toBe(
			260,
		);
		expect(rests().later.main.sort((a, b) => a - b)).toEqual([110, 260]);
	});
});
