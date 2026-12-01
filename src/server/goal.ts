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
import type { LiftDay } from "#/engine/run/schedule.ts";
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

/**
 * Her strength sessions in this week's stored Health & energy plan (week = Monday's day
 * number), as lifting days for the run scheduler: where she put them, skipped ones left out.
 * Every session works the legs (squat and hinge patterns), so each counts as a leg day for the
 * no-hard-run-before-legs rule. Null before the week is planned.
 */
export function healthLiftDays(week: number): LiftDay[] | null {
	const row = db
		.select({ queue: planWeeks.queue })
		.from(planWeeks)
		.where(mineAnd(planWeeks, eq(planWeeks.weekStart, isoOf(week))))
		.get();
	if (!row) return null;
	return row.queue
		.filter((q) => q.kind === "strength" && q.status !== "skipped")
		.map((q) => ({
			day: week + q.day,
			id: q.id,
			name: q.label ? `Strength ${q.label}` : "Strength",
			heavyLower: true,
			done: false,
		}));
}
