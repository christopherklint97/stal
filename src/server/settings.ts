// Gym settings (bar, plates, warm-ups, ...) are per user, in `user_setting`.
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { userSettings } from "#/db/schema/index.ts";
import { type GymSettings, withDefaults } from "#/engine/settings.ts";
import { mineAnd, uid } from "./context.ts";

const KEY = "gym";

export function getSettings(): GymSettings {
	const row = db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, KEY)))
		.get();
	return withDefaults(row?.value);
}

export function saveSettings(input: unknown): GymSettings {
	const value = withDefaults(input);
	db.insert(userSettings)
		.values({ userId: uid(), key: KEY, value })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value },
		})
		.run();
	return value;
}
