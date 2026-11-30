// Everything the phone needs to train offline, cached in IndexedDB (src/lib/store.ts). Every
// module below reads the signed-in user from the request context and scopes by it.
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { userProfiles, users } from "#/db/schema/index.ts";
import { isLocale } from "#/i18n/locale.ts";
import type { Bootstrap, MeDto } from "#/lib/api-types.ts";
import { currentUser, mine } from "./context.ts";
import { engineState, liftStates } from "./engine.ts";
import { env } from "./env.ts";
import { listExercises } from "./exercises.ts";
import { goalOf, healthToday } from "./health.ts";
import { activeSession, performanceSummary } from "./history.ts";
import { activeConfig, activeProgramme } from "./programme.ts";
import { loadRoutines } from "./routines.ts";
import { getSettings, getUiPrefs } from "./settings.ts";

/** The signed-in account, with the stored language choice (null = follow the browser). */
export function me(): MeDto {
	const u = currentUser();
	const locale = db
		.select({ locale: users.locale })
		.from(users)
		.where(eq(users.id, u.id))
		.get()?.locale;
	return {
		id: u.id,
		username: u.username,
		displayName: u.displayName,
		role: u.role,
		locale: isLocale(locale) ? locale : null,
	};
}

export function bootstrap(): Bootstrap {
	const active = activeSession();
	const now = Date.now();
	const states = liftStates(active?.session.id);
	const programme = activeProgramme(now);
	return {
		serverTime: Date.now(),
		user: me(),
		push: {
			publicKey:
				env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
					? env.VAPID_PUBLIC_KEY
					: null,
		},
		settings: getSettings(),
		ui: getUiPrefs(),
		exercises: listExercises(),
		routines: loadRoutines({ programmeId: null }),
		programme,
		...performanceSummary(active?.session.id),
		liftStates: states,
		engine: engineState({ now, states, programme, config: activeConfig() }),
		activeSession: active,
		goal: db.select().from(userProfiles).where(mine(userProfiles)).get()
			? goalOf().goal
			: null,
		health: healthToday(now),
	};
}
