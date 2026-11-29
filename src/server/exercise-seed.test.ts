import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { exerciseMuscles, exercises } from "#/db/schema/index.ts";
import { loadDataset, seedExercises } from "./exercise-seed.ts";

describe("exercise seed", () => {
	test("loads the dataset with load types and muscles, idempotently", async () => {
		const list = await loadDataset();
		expect(list.length).toBeGreaterThan(800);
		db.insert(exercises)
			.values({
				id: "custom-1",
				name: "My press",
				loadType: "machine",
				source: "custom",
			})
			.run();
		seedExercises(db, list);
		db.update(exercises)
			.set({ archived: true })
			.where(eq(exercises.id, "Barbell_Squat"))
			.run();
		seedExercises(db, list);
		const squat = db
			.select()
			.from(exercises)
			.where(eq(exercises.id, "Barbell_Squat"))
			.get();
		expect(squat).toMatchObject({
			loadType: "barbell",
			source: "free-exercise-db",
			archived: true,
		});
		const muscles = db
			.select()
			.from(exerciseMuscles)
			.where(eq(exerciseMuscles.exerciseId, "Barbell_Squat"))
			.all();
		expect(
			muscles.filter((m) => m.role === "primary").map((m) => m.muscle),
		).toEqual(["quadriceps"]);
		expect(
			db
				.select()
				.from(exercises)
				.where(eq(exercises.source, "free-exercise-db"))
				.all(),
		).toHaveLength(list.length);
		expect(
			db.select().from(exercises).where(eq(exercises.id, "custom-1")).get()
				?.name,
		).toBe("My press");
		expect(
			db
				.select()
				.from(exercises)
				.where(eq(exercises.id, "Dumbbell_Bicep_Curl"))
				.get()?.loadType,
		).toBe("dumbbell");
	});
});
