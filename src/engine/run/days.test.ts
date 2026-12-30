import { describe, expect, test } from "bun:test";
import { dayOf, localDay, localHour, startOfDay } from "./days.ts";

const iso = (ms: number) => new Date(ms).toISOString();

describe("local days as moments", () => {
	test("midnight and morning where the user is, in winter and summer", () => {
		const tz = "Europe/Stockholm";
		expect(iso(startOfDay(dayOf("2026-12-07"), tz))).toBe(
			"2026-12-06T23:00:00.000Z",
		);
		expect(iso(localHour(dayOf("2026-07-06"), 6, tz))).toBe(
			"2026-07-06T04:00:00.000Z",
		);
		expect(iso(startOfDay(dayOf("2026-12-07"), "America/New_York"))).toBe(
			"2026-12-07T05:00:00.000Z",
		);
	});

	test("the week of a clock change is an hour longer or shorter", () => {
		const hours = (monday: string) => {
			const day = dayOf(monday);
			const tz = "Europe/Stockholm";
			return (startOfDay(day + 7, tz) - startOfDay(day, tz)) / 3_600_000;
		};
		expect(hours("2026-03-23")).toBe(167);
		expect(hours("2026-10-19")).toBe(169);
		expect(hours("2026-12-07")).toBe(168);
	});

	test("the first moment of a day belongs to it, the one before doesn't", () => {
		for (const tz of ["Europe/Stockholm", "Asia/Kolkata", "Pacific/Auckland"])
			for (let day = dayOf("2026-01-01"); day < dayOf("2027-01-01"); day++) {
				const at = startOfDay(day, tz);
				expect(localDay(at, tz)).toBe(day);
				expect(localDay(at - 1, tz)).toBe(day - 1);
			}
	});

	test("an unknown time zone reads as UTC", () => {
		expect(iso(localHour(dayOf("2026-12-07"), 6, "Not/AZone"))).toBe(
			"2026-12-07T06:00:00.000Z",
		);
	});
});
