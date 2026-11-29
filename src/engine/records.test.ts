import { describe, expect, test } from "bun:test";
import {
	applySet,
	emptyBests,
	headline,
	type PrSet,
	prsForSet,
	replay,
} from "./records.ts";

let n = 0;
// Each set in its own session unless a test says otherwise.
const set = (
	weightKg: number,
	reps: number,
	over: Partial<PrSet> = {},
): PrSet => ({
	id: `s${++n}`,
	sessionId: `session-${n}`,
	weightKg,
	reps,
	setType: "working",
	completedAt: n * 1000,
	...over,
});

describe("PR detection", () => {
	test("the first session only sets the baseline", () => {
		expect(prsForSet(emptyBests(), set(100, 5))).toEqual([]);
		const first = applySet(emptyBests(), set(100, 5, { sessionId: "first" }));
		expect(prsForSet(first, set(110, 5, { sessionId: "first" }))).toEqual([]);
		expect(prsForSet(first, set(110, 5, { sessionId: "second" }))).not.toEqual(
			[],
		);
	});

	test("heavier weight is a weight, e1RM and volume PR", () => {
		const bests = applySet(emptyBests(), set(100, 5));
		const hits = prsForSet(bests, set(105, 5));
		expect(hits.map((h) => h.kind).sort()).toEqual([
			"e1rm",
			"reps",
			"volume",
			"weight",
		]);
		expect(headline(hits)?.kind).toBe("e1rm");
		expect(hits.find((h) => h.kind === "weight")?.previous).toBe(100);
	});

	test("more reps at the same weight beats e1RM and volume, not weight", () => {
		const bests = applySet(emptyBests(), set(100, 5));
		const kinds = prsForSet(bests, set(100, 6)).map((h) => h.kind);
		expect(kinds).toContain("e1rm");
		expect(kinds).toContain("volume");
		expect(kinds).not.toContain("weight");
		// no rep PR: nothing was ever done for exactly 6 reps
		expect(kinds).not.toContain("reps");
	});

	test("rep PR: heavier for the same number of reps", () => {
		let bests = applySet(emptyBests(), set(100, 8));
		bests = applySet(bests, set(120, 3));
		const hits = prsForSet(bests, set(105, 8));
		expect(hits.find((h) => h.kind === "reps")).toMatchObject({
			reps: 8,
			value: 105,
			previous: 100,
		});
		expect(hits.map((h) => h.kind)).not.toContain("weight");
	});

	test("RPE lowers reps to failure into the e1RM", () => {
		const bests = applySet(emptyBests(), set(100, 5)); // failure assumed: 116.7
		// 100 × 5 @ RPE 7 = 8 reps to failure: 126.7
		const hits = prsForSet(bests, set(100, 5, { rpe: 7 }));
		expect(headline(hits)?.kind).toBe("e1rm");
		expect(headline(hits)?.value).toBeCloseTo(126.667, 2);
	});

	test("warm-ups, unfinished sets and empty loads never count", () => {
		const bests = applySet(emptyBests(), set(100, 5));
		expect(prsForSet(bests, set(200, 5, { setType: "warmup" }))).toEqual([]);
		expect(prsForSet(bests, set(200, 5, { completedAt: null }))).toEqual([]);
		expect(prsForSet(bests, set(0, 20))).toEqual([]);
		expect(applySet(bests, set(200, 5, { setType: "warmup" }))).toBe(bests);
	});

	test("replay records events in completion order", () => {
		const a = set(100, 5, { completedAt: 3000, sessionId: "s2" });
		const b = set(90, 5, { completedAt: 1000, sessionId: "s1" });
		const c = set(110, 3, { completedAt: 5000, sessionId: "s3" });
		const { bests, events } = replay([c, a, b]);
		expect(bests.weight).toBe(110);
		expect(bests.count).toBe(3);
		expect(
			events.filter((e) => e.kind === "weight").map((e) => e.sessionId),
		).toEqual(["s2", "s3"]);
		expect(events.every((e) => e.sessionId !== "s1")).toBe(true);
	});
});
