import { describe, expect, test } from "bun:test";
import {
	defaultHealthProfile,
	type HealthProfile,
	healthMode,
	modeNotes,
} from "./profile.ts";
import { dueReminders, openReminders, REMINDER_DAYS } from "./reminders.ts";

const DAY = 86_400_000;
const T0 = Date.parse("2026-01-05T10:00:00Z");

const profile = (over: Partial<HealthProfile> = {}): HealthProfile => ({
	...defaultHealthProfile(T0),
	tz: "Europe/Stockholm",
	...over,
});
const kinds = (p: HealthProfile, at: number) =>
	dueReminders(p, at).map((r) => r.kind);

describe("re-screen every 12 months", () => {
	test("due a year after the screen, then every four weeks until she redoes it", () => {
		const p = profile();
		expect(kinds(p, T0 + 364 * DAY)).toEqual([]);
		const first = dueReminders(p, T0 + 365 * DAY)[0];
		expect(first?.kind).toBe("rescreen");
		// The same occurrence for four weeks; then the next one.
		expect(dueReminders(p, T0 + 392 * DAY)[0]?.key).toBe(first?.key);
		expect(dueReminders(p, T0 + 393 * DAY)[0]?.key).not.toBe(first?.key);
		// A fresh screen restarts the clock.
		const again = profile({ screen: { ...p.screen, at: T0 + 400 * DAY } });
		expect(kinds(again, T0 + 401 * DAY)).toEqual([]);
	});

	test("a dismissal hides this occurrence only", () => {
		const p = profile();
		const at = T0 + 366 * DAY;
		const r = dueReminders(p, at)[0];
		expect(openReminders(p, at, { rescreen: r?.key })).toEqual([]);
		expect(
			openReminders(p, at + REMINDER_DAYS.rescreenRepeat * DAY, {
				rescreen: r?.key,
			}).map((x) => x.kind),
		).toEqual(["rescreen"]);
	});
});

describe("light plan", () => {
	const light = profile({
		screen: {
			answers: {
				heart: false,
				chest_pain: false,
				dizziness: false,
				chronic: true,
				medication: false,
				joint: false,
				supervised: false,
			},
			cleared: "unsure",
			assessed: false,
			regions: [],
			at: T0,
		},
	});

	test("a reminder after two weeks, and every two weeks while it lasts", () => {
		expect(kinds(light, T0 + 13 * DAY)).toEqual([]);
		const a = dueReminders(light, T0 + 14 * DAY);
		expect(a.map((r) => r.kind)).toEqual(["light"]);
		const b = dueReminders(light, T0 + 28 * DAY);
		expect(b[0]?.key).not.toBe(a[0]?.key);
		// Cleared: the full plan, no light reminder.
		const cleared = profile({
			screen: { ...light.screen, cleared: "yes" },
		});
		expect(kinds(cleared, T0 + 14 * DAY)).toEqual([]);
	});
});

describe("pregnancy", () => {
	const pregnant = (due: string | null) =>
		profile({
			pregnancy: { status: "pregnant", since: "2026-01-05", due },
		});

	test("asked every four weeks from her latest answer", () => {
		const p = pregnant("2026-08-01");
		expect(kinds(p, T0 + 27 * DAY)).toEqual([]);
		const a = dueReminders(p, T0 + 28 * DAY);
		expect(a.map((r) => r.kind)).toEqual(["pregnancy"]);
		expect(dueReminders(p, T0 + 56 * DAY)[0]?.key).not.toBe(a[0]?.key);
	});

	test("past the due date: still the pregnancy plan, and a birth-date prompt", () => {
		const p = pregnant("2026-03-01");
		const before = Date.parse("2026-02-28T10:00:00Z");
		const after = Date.parse("2026-03-02T10:00:00Z");
		expect(healthMode(p, before)).toBe("pregnancy");
		// Overdue: nothing moves on its own while she says she is pregnant.
		expect(healthMode(p, after)).toBe("pregnancy");
		expect(modeNotes(p, after)).toEqual(["pregnancy"]);
		expect(kinds(p, after)).toEqual(["birth"]);
		// Months later it still holds, and the birth prompt keeps coming back.
		const late = Date.parse("2026-06-01T10:00:00Z");
		expect(healthMode(p, late)).toBe("pregnancy");
		expect(kinds(p, late)).toEqual(["birth"]);
		expect(dueReminders(p, late)[0]?.key).not.toBe(
			dueReminders(p, after)[0]?.key,
		);
		// Postpartum counts from the birth date she enters.
		const born = {
			...p,
			pregnancy: {
				status: "postpartum" as const,
				since: "2026-05-20",
				due: null,
			},
		};
		expect(healthMode(born, late)).toBe("postpartum");
		expect(kinds(born, late)).toEqual([]);
		expect(healthMode(born, Date.parse("2026-08-13T10:00:00Z"))).toBe("normal");
		// No due date: the four-weekly check carries on.
		expect(healthMode(pregnant(null), after)).toBe("pregnancy");
		expect(kinds(pregnant(null), after)).toEqual(["pregnancy"]);
	});
});
