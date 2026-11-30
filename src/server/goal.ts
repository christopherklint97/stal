// The signed-in user's goal and Health & energy profile. Kept apart from health.ts so the run
// plan and settings can read it without importing the whole health service.
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { planWeeks, userProfiles } from "#/db/schema/index.ts";
import {
	GOALS,
	type Goal,
	type HealthProfile,
} from "#/engine/health/profile.ts";
import { isoOf, localDay, weekOf } from "#/engine/run/days.ts";
import { mine, mineAnd } from "./context.ts";

export function goalOf(): { goal: Goal; health: HealthProfile | null } {
	const row = db.select().from(userProfiles).where(mine(userProfiles)).get();
	const goal = (GOALS as readonly string[]).includes(row?.goal ?? "")
		? (row?.goal as Goal)
		: "strength";
	return { goal, health: goal === "health" ? (row?.health ?? null) : null };
}

/**
 * Drop this week's stored Health & energy plan so the next read plans it again: after a change
 * to her answers or to the run plan the walk-run path draws on. Done sessions keep counting.
 */
export function replanHealthWeek(now = Date.now()): void {
	const p = goalOf().health;
	if (!p) return;
	const weekStart = isoOf(weekOf(localDay(now, p.tz)));
	db.delete(planWeeks)
		.where(mineAnd(planWeeks, eq(planWeeks.weekStart, weekStart)))
		.run();
}
