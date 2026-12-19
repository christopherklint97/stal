// Extra workouts: added on top of the programme's plan for a day. Their session carries the
// plan item `extra:<id>`, so it never counts as the planned session it was started from (the
// rotation stays where it was) while its sets and loads go through the engine like any other.

const PREFIX = "extra:";

/** The plan item of an extra workout's session. */
export const extraPlanItem = (id: string) => `${PREFIX}${id}`;

/** The extra workout a session was started for, from its plan item (null: none). */
export function extraOf(planItem: string | null | undefined): string | null {
	return planItem?.startsWith(PREFIX) ? planItem.slice(PREFIX.length) : null;
}
