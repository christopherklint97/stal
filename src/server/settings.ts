import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { appSettings } from "#/db/schema/index.ts";
import { type GymSettings, withDefaults } from "#/engine/settings.ts";

const KEY = "gym";

export function getSettings(): GymSettings {
	const row = db
		.select()
		.from(appSettings)
		.where(eq(appSettings.key, KEY))
		.get();
	return withDefaults(row?.value);
}

export function saveSettings(input: unknown): GymSettings {
	const value = withDefaults(input);
	db.insert(appSettings)
		.values({ key: KEY, value })
		.onConflictDoUpdate({ target: appSettings.key, set: { value } })
		.run();
	return value;
}
