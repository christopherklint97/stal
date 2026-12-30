// Calendar days for the run engine. The engine works on local calendar days ("day numbers":
// days since 1970-01-01 of the owner's local date), so week boundaries and "the next morning"
// follow the owner's clock, not UTC. The server converts timestamps at the edge.

export const DAY_MS = 86_400_000;

/** Monday = 0 … Sunday = 6 (day 0, 1970-01-01, was a Thursday). */
export const weekday = (day: number) => (((day + 3) % 7) + 7) % 7;

/** The Monday of the week containing `day`. */
export const weekOf = (day: number) => day - weekday(day);

/** "YYYY-MM-DD" → day number. */
export function dayOf(iso: string): number {
	return Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY_MS);
}

/** Day number → "YYYY-MM-DD". */
export function isoOf(day: number): string {
	return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

// Making a formatter is far slower than using one, and the statistics read years of workouts.
const formatters = new Map<string, Intl.DateTimeFormat>();
function dayFormat(tz: string): Intl.DateTimeFormat {
	let f = formatters.get(tz);
	if (!f) {
		f = new Intl.DateTimeFormat("en-CA", {
			timeZone: tz,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		});
		formatters.set(tz, f);
	}
	return f;
}

/** The local day number of a timestamp in a time zone (falls back to UTC). */
export function localDay(ms: number, tz = "UTC"): number {
	try {
		return dayOf(dayFormat(tz).format(new Date(ms)));
	} catch {
		return Math.floor(ms / DAY_MS);
	}
}

/** How far `tz` is ahead of UTC at `ms` (local wall clock minus UTC). */
function offsetAt(ms: number, tz: string): number {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone: tz,
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
		second: "numeric",
		hourCycle: "h23",
	}).formatToParts(new Date(ms));
	const n = (type: string) =>
		Number(parts.find((p) => p.type === type)?.value ?? 0);
	const wall = Date.UTC(
		n("year"),
		n("month") - 1,
		n("day"),
		n("hour"),
		n("minute"),
		n("second"),
	);
	return wall - Math.floor(ms / 1000) * 1000;
}

/** When local day `day` reaches `hour` o'clock in a time zone, also across clock changes. */
export function localHour(day: number, hour: number, tz = "UTC"): number {
	const guess = day * DAY_MS + hour * 3_600_000;
	try {
		return guess - offsetAt(guess - offsetAt(guess, tz), tz);
	} catch {
		return guess;
	}
}

/** Midnight that starts local day `day`: sums over local days run between two of these. */
export const startOfDay = (day: number, tz = "UTC") => localHour(day, 0, tz);
