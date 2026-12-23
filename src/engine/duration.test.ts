import { expect, test } from "bun:test";
import { lastSetAt, workoutMs } from "./duration.ts";

const MIN = 60_000;
const at = 1_000_000_000;
const minutes = (end: number | null, last: number | null) =>
	workoutMs({
		startedAt: at,
		endedAt: end == null ? null : at + end * MIN,
		lastSetAt: last == null ? null : at + last * MIN,
	}) / MIN;

test("a workout's time is start to end", () => {
	expect(minutes(45, 44)).toBe(45);
	// Stretching after the last set counts.
	expect(minutes(70, 45)).toBe(70);
	expect(minutes(null, 10)).toBe(0);
});

test("left open, it stops half an hour after the last set", () => {
	expect(minutes(50 * 60, 45)).toBe(75);
	// Without a set, at most two hours.
	expect(minutes(50 * 60, null)).toBe(120);
	expect(minutes(10, null)).toBe(10);
});

test("sets stamped outside the workout", () => {
	expect(minutes(40, 5000)).toBe(40);
	expect(minutes(20, -60)).toBe(20);
	expect(lastSetAt([{ completedAt: 5 }, { completedAt: 9 }, {}])).toBe(9);
	expect(lastSetAt([{ completedAt: null }])).toBeNull();
});
