// The rest settings reach the whole programme, not only its ramp-in weeks, and keep doing so
// when they change again.
import { beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { routineExercises } from "#/db/schema/index.ts";
import { DEFAULT_SETTINGS } from "#/engine/settings.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { applyDraft, createDraft } from "./drafts.ts";
import { ensureExercises } from "./exercise-seed.ts";
import { activeProgramme, createProgramme } from "./programme.ts";
import { saveSettings } from "./settings.ts";

beforeAll(() => ensureExercises(db));

const save = (main: number, secondary: number, accessory: number) =>
	saveSettings({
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

const programme = () =>
	createProgramme({
		daysPerWeek: 4,
		rampWeeks: 3,
		monthsOff: 6,
		startDate: "2026-12-07",
		baselines: {},
	});

test("a changed rest setting reaches every phase of the stored programme, again and again", () => {
	asUser(createTestUser(), () => {
		// Made with the lifter's own rests: they still follow a later change.
		save(200, 80, 50);
		programme();
		expect(rests()).toEqual({
			ramp: { main: [120], secondary: [80] },
			later: { main: [200], secondary: [80], accessory: [50, 80] },
		});
		save(100, 170, 70);
		expect(rests()).toEqual({
			ramp: { main: [100], secondary: [90] },
			later: { main: [100], secondary: [170], accessory: [70, 170] },
		});
	});
});

test("a rest set by hand stays, also when the setting passes through its value", () => {
	asUser(createTestUser(), () => {
		programme();
		const lift = () =>
			activeProgramme()
				?.sessions.at(-1)
				?.exercises.find((e) => e.role === "main");
		db.update(routineExercises)
			.set({ restSeconds: 240 })
			.where(eq(routineExercises.id, lift()?.id ?? ""))
			.run();
		for (const main of [180, 240, 180, 100]) {
			save(main, 150, 90);
			expect(lift()?.restSeconds).toBe(240);
			expect(rests().later.main).toContain(main);
		}
	});
});

test("a swapped exercise rests like the new one and keeps following the settings", () => {
	asUser(createTestUser(), () => {
		save(60, 60, 60);
		programme();
		const items = () =>
			(activeProgramme()?.sessions ?? []).flatMap((s) => s.exercises);
		const swap = (fromExerciseId: string, toExerciseId: string) => {
			const before = items().filter((e) => e.exerciseId === fromExerciseId);
			expect(before.length).toBeGreaterThan(1);
			// One of them has a rest set by hand.
			const byHand = before.at(-1)?.id ?? "";
			db.update(routineExercises)
				.set({ restSeconds: 200 })
				.where(eq(routineExercises.id, byHand))
				.run();
			const draft = createDraft({
				source: "engine",
				payload: { kind: "swap_exercise", fromExerciseId, toExerciseId },
				rationale: "swap",
			});
			expect(draft.validation.violations).toEqual([]);
			applyDraft(draft.id);
			for (const { id } of before) {
				const now = items().find((e) => e.id === id);
				expect(now?.exerciseId).toBe(toExerciseId);
				expect(now?.restSeconds).toBe(id === byHand ? 200 : 60);
			}
		};
		swap("Incline_Dumbbell_Press", "Dumbbell_Flyes");
		swap("Triceps_Pushdown_-_Rope_Attachment", "Bench_Dips");
	});
});
