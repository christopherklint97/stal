// The Health & energy daily check-in (research 05 §4.3) as other services read it: the run
// plan takes today's answer the same way her week does, so /run and Today agree.
import { asc, gte } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { dailyCheckins } from "#/db/schema/index.ts";
import {
	adjustToday,
	type DailyCheckin,
	type DayAdjustment,
} from "#/engine/health/checkin.ts";
import { isoOf } from "#/engine/run/days.ts";
import { mineAnd } from "./context.ts";

export function checkinsSince(from: string): DailyCheckin[] {
	return db
		.select({
			date: dailyCheckins.date,
			energy: dailyCheckins.energy,
			mood: dailyCheckins.mood,
			sleep: dailyCheckins.sleep,
			ill: dailyCheckins.ill,
		})
		.from(dailyCheckins)
		.where(mineAnd(dailyCheckins, gte(dailyCheckins.date, from)))
		.orderBy(asc(dailyCheckins.date))
		.all() as DailyCheckin[];
}

/** Today's check-in applied to a run (`today` is her local day number), or null before it. */
export function runDayAdjustment(today: number): DayAdjustment | null {
	const checkins = checkinsSince(isoOf(today - 27));
	const iso = isoOf(today);
	const c = checkins.find((x) => x.date === iso);
	return c
		? adjustToday(
				"run",
				c,
				checkins.filter((x) => x.date !== iso),
			)
		: null;
}
