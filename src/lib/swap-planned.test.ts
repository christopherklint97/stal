import { describe, expect, test } from "bun:test";
import type { PlannedExercise } from "#/engine/health/session.ts";
import { startPlanned, swapPlanned } from "./workout.ts";

const NOW = Date.parse("2026-12-02T08:00:00Z");

const planned = (over: Partial<PlannedExercise> = {}): PlannedExercise => ({
	exerciseId: "stal-sit-to-stand",
	slot: "squat@db",
	sets: 3,
	repMin: 8,
	repMax: 15,
	target: 15,
	timed: false,
	uni: false,
	tempo: null,
	band: null,
	loadKg: null,
	targetRir: 2,
	restS: 20,
	supersetGroup: null,
	reason: "CALIBRATE",
	...over,
});

describe("swapPlanned (harder version in the logger)", () => {
	const start = () =>
		startPlanned(
			{ now: NOW, tz: "Europe/Stockholm" },
			{
				plan: {
					format: "circuit",
					minutes: 20,
					rounds: 3,
					exercises: [
						planned(),
						planned({ exerciseId: "stal-wall-push-up", slot: "push@db" }),
					],
				},
				title: "Strength A",
				planItem: "2026-11-30:S-A",
			},
		).state;

	test("the entry becomes the new exercise as planned and keeps its slot", () => {
		const s = start();
		const old = s.entries[0];
		if (!old) throw new Error("no entry");
		const step = swapPlanned(
			s,
			old.id,
			planned({ exerciseId: "Bodyweight_Squat", reason: "HARDER" }),
			NOW + 1000,
		);
		const live = step.state.entries.filter((e) => e.deletedAt == null);
		expect(live.map((e) => e.exerciseId)).toEqual([
			"Bodyweight_Squat",
			"stal-wall-push-up",
		]);
		const entry = live[0];
		expect(entry).toMatchObject({
			slot: "squat@db",
			progression: "health",
			targetReason: "HARDER",
			replacedExerciseId: "stal-sit-to-stand",
			supersetGroup: old.supersetGroup,
		});
		const sets = step.state.sets.filter(
			(x) => x.sessionExerciseId === entry?.id,
		);
		expect(sets.map((x) => x.targetReps)).toEqual([15, 15, 15]);
		// The old entry had nothing done: it is deleted, its sets too.
		expect(step.state.sets.some((x) => x.sessionExerciseId === old.id)).toBe(
			false,
		);
		expect(
			step.changes.some(
				(c) => c.kind === "entry" && c.row.id === old.id && c.row.deletedAt,
			),
		).toBe(true);
	});

	test("done sets stay on the old entry; only the sets left move over", () => {
		const s = start();
		const old = s.entries[0];
		if (!old) throw new Error("no entry");
		const first = s.sets.find((x) => x.sessionExerciseId === old.id);
		const withDone = {
			...s,
			sets: s.sets.map((x) =>
				x.id === first?.id ? { ...x, completedAt: NOW + 500 } : x,
			),
		};
		const step = swapPlanned(
			withDone,
			old.id,
			planned({ exerciseId: "Bodyweight_Squat" }),
			NOW + 1000,
		);
		const live = step.state.entries.filter((e) => e.deletedAt == null);
		expect(live.map((e) => e.exerciseId)).toEqual([
			"stal-sit-to-stand",
			"Bodyweight_Squat",
			"stal-wall-push-up",
		]);
		const moved = step.state.sets.filter(
			(x) => x.sessionExerciseId === live[1]?.id,
		);
		expect(moved).toHaveLength(2);
	});
});
