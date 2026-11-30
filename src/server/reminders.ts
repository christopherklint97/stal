// Health & energy reminders (src/engine/health/reminders.ts) on the server: which ones Today
// shows, dismissals, and a web push for each new occurrence on the devices she subscribed.
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { userSettings } from "#/db/schema/index.ts";
import {
	openReminders,
	type Reminder,
	type ReminderKind,
} from "#/engine/health/reminders.ts";
import { tr } from "#/i18n/locale.ts";
import { mineAnd, uid } from "./context.ts";
import { goalOf } from "./goal.ts";
import { HttpError } from "./http.ts";
import { pushEnabled, pushToUser } from "./push.ts";

const KEY = "health.reminders";

/** Per kind, the occurrence key she dismissed and the one already pushed. */
type Stored = {
	dismissed: Partial<Record<ReminderKind, string>>;
	pushed: Partial<Record<ReminderKind, string>>;
};

function stored(): Stored {
	const v = db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, KEY)))
		.get()?.value as Partial<Stored> | undefined;
	return { dismissed: v?.dismissed ?? {}, pushed: v?.pushed ?? {} };
}

function store(value: Stored) {
	db.insert(userSettings)
		.values({ userId: uid(), key: KEY, value })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value },
		})
		.run();
}

/** Reminders due and not dismissed, for Today. */
export function healthReminders(now = Date.now()): Reminder[] {
	const p = goalOf().health;
	return p ? openReminders(p, now, stored().dismissed) : [];
}

/** Hide the current occurrence; the next one shows again. */
export function dismissReminder(kind: ReminderKind, now = Date.now()) {
	const r = healthReminders(now).find((x) => x.kind === kind);
	if (!r) throw new HttpError(404, "not due");
	const s = stored();
	store({ ...s, dismissed: { ...s.dismissed, [kind]: r.key } });
	return { ok: true };
}

const PUSH_TEXT: Record<
	ReminderKind,
	{ title: Record<"en" | "sv", string>; body: Record<"en" | "sv", string> }
> = {
	rescreen: {
		title: { en: "Yearly health check", sv: "Årlig hälsokoll" },
		body: {
			en: "It's been a year: take a minute to go through the health questions again.",
			sv: "Det har gått ett år: ta en minut och gå igenom hälsofrågorna igen.",
		},
	},
	light: {
		title: { en: "Your light plan", sv: "Din lätta plan" },
		body: {
			en: "Two weeks in the light plan. Has a doctor said exercise is okay? Update your answers.",
			sv: "Två veckor i den lätta planen. Har en läkare sagt att träning är okej? Uppdatera dina svar.",
		},
	},
	pregnancy: {
		title: { en: "Pregnancy update", sv: "Graviditetsuppdatering" },
		body: {
			en: "A quick check: is your pregnancy answer still right?",
			sv: "En snabb koll: stämmer ditt svar om graviditeten fortfarande?",
		},
	},
	birth: {
		title: {
			en: "Your due date has passed",
			sv: "Ditt beräknade datum har passerat",
		},
		body: {
			en: "Has the baby arrived? Add the birth date and your plan follows.",
			sv: "Har bebisen kommit? Lägg in födelsedatumet så följer planen med.",
		},
	},
};

/** Pushes go out in the day, her time. */
const PUSH_HOURS = [9, 20] as const;

/**
 * For the job: push each new occurrence once, in the day, to her subscribed devices. Nothing is
 * marked pushed until a device took it, so turning push on later still delivers it.
 */
export async function pushReminders(
	now = Date.now(),
	send: typeof pushToUser | null = pushEnabled ? pushToUser : null,
): Promise<number> {
	if (!send) return 0;
	const p = goalOf().health;
	if (!p) return 0;
	const hour = Number(
		new Intl.DateTimeFormat("en-GB", {
			hour: "numeric",
			hourCycle: "h23",
			timeZone: p.tz,
		}).format(now),
	);
	if (hour < PUSH_HOURS[0] || hour >= PUSH_HOURS[1]) return 0;
	const s = stored();
	const pushed: Partial<Record<ReminderKind, string>> = {};
	for (const r of openReminders(p, now, s.dismissed)) {
		if (s.pushed[r.kind] === r.key) continue;
		const text = PUSH_TEXT[r.kind];
		const n = await send(
			{
				title: tr(text.title),
				body: tr(text.body),
				path: "/",
				tag: `health-${r.kind}`,
			},
			24 * 3600,
		);
		if (n > 0) pushed[r.kind] = r.key;
	}
	const sent = Object.keys(pushed).length;
	// Read again: a dismissal may have landed while the pushes were out.
	if (sent > 0) {
		const cur = stored();
		store({ ...cur, pushed: { ...cur.pushed, ...pushed } });
	}
	return sent;
}
