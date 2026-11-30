// Per-user settings in `user_setting`: gym settings (bar, plates, warm-ups, ...) under "gym" and
// the show/hide switches under "ui".
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import { userSettings } from "#/db/schema/index.ts";
import {
	DEFAULT_SETTINGS,
	type GymSettings,
	HEALTH_GYM_DEFAULTS,
	type UiPrefs,
	uiWithDefaults,
	withDefaults,
} from "#/engine/settings.ts";
import { mineAnd, uid } from "./context.ts";
import { goalOf, replanHealthWeek } from "./goal.ts";

const KEY = "gym";
const UI_KEY = "ui";

function read(key: string): unknown {
	return db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, key)))
		.get()?.value;
}

function write(key: string, value: unknown) {
	db.insert(userSettings)
		.values({ userId: uid(), key, value })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value },
		})
		.run();
}

/** Health & energy users start from gentler defaults; what she saves always wins. */
const baseFor = () =>
	goalOf().goal === "health" ? HEALTH_GYM_DEFAULTS : DEFAULT_SETTINGS;

export function getSettings(): GymSettings {
	return withDefaults(read(KEY), baseFor());
}

export function saveSettings(input: unknown): GymSettings {
	const value = withDefaults(input, baseFor());
	write(KEY, value);
	return value;
}

export const uiPrefsInput = z
	.object({ running: z.boolean(), gym: z.boolean() })
	.partial();

export function getUiPrefs(): UiPrefs {
	return uiWithDefaults(read(UI_KEY));
}

/** Only hides parts of the app: no data, plan or setting changes beyond the switch itself. */
export function saveUiPrefs(patch: z.infer<typeof uiPrefsInput>): UiPrefs {
	const before = getUiPrefs();
	const value = { ...before, ...patch };
	write(UI_KEY, value);
	// Running in or out of her Health & energy week: plan this week again.
	if (value.running !== before.running) replanHealthWeek();
	return value;
}
