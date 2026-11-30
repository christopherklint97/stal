// Health & energy reminders (research 05 §5.3–5.4): the yearly PAR-Q re-screen, a nudge after
// two weeks in the light plan, and the pregnancy status check every four weeks, which ends at
// her due date and becomes "has the baby arrived?". Each reminder comes due in occurrences; a
// dismissal hides the current occurrence only, so it comes back when the next one is due.
import { dayOf, localDay } from "../run/days.ts";
import { type HealthProfile, modeNotes, weeksSince } from "./profile.ts";

export const REMINDER_KINDS = [
	"rescreen",
	"light",
	"pregnancy",
	"birth",
] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

/** Days: when each reminder first comes due and how often it comes back (design choices). */
export const REMINDER_DAYS = {
	/** PAR-Q+ guidance: re-screen every 12 months... */
	rescreen: 365,
	/** ...and, until she does, ask again every four weeks. */
	rescreenRepeat: 28,
	/** §5.3: light mode, a reminder after two weeks (and every two weeks while it lasts). */
	light: 14,
	/** §5.4: update the pregnancy status every four weeks. */
	pregnancy: 28,
	/** After the due date: ask for the birth date every two weeks until she updates. */
	birthRepeat: 14,
} as const;

export type Reminder = {
	kind: ReminderKind;
	/** Identifies this occurrence: a new one (or a new answer) gives a new key. */
	key: string;
	/** The local day number it came due. */
	dueDay: number;
};

/** Whole occurrences since `first` (0 = the first one), or null before it. */
function occurrence(today: number, first: number, every: number) {
	return today < first ? null : Math.floor((today - first) / every);
}

/** Past her stated due date (§5.4): the four-weekly check becomes "has the baby arrived?". */
export function duePassed(
	p: Pick<HealthProfile, "pregnancy">,
	now: number,
): boolean {
	const w = weeksSince(p.pregnancy.due, now);
	return p.pregnancy.status === "pregnant" && w != null && w >= 0;
}

/** Every reminder due now, dismissed or not. */
export function dueReminders(p: HealthProfile, now: number): Reminder[] {
	const today = localDay(now, p.tz);
	const out: Reminder[] = [];
	const add = (
		kind: ReminderKind,
		anchor: string | number,
		n: number | null,
		first: number,
		every: number,
	) => {
		if (n != null)
			out.push({
				kind,
				key: `${kind}:${anchor}:${n}`,
				dueDay: first + n * every,
			});
	};

	const screened = localDay(p.screen.at, p.tz);
	{
		const first = screened + REMINDER_DAYS.rescreen;
		const every = REMINDER_DAYS.rescreenRepeat;
		add("rescreen", screened, occurrence(today, first, every), first, every);
	}
	if (modeNotes(p, now).includes("light")) {
		const first = screened + REMINDER_DAYS.light;
		const every = REMINDER_DAYS.light;
		add("light", screened, occurrence(today, first, every), first, every);
	}
	if (p.pregnancy.status === "pregnant") {
		if (duePassed(p, now) && p.pregnancy.due) {
			const first = dayOf(p.pregnancy.due);
			const every = REMINDER_DAYS.birthRepeat;
			add(
				"birth",
				p.pregnancy.due,
				occurrence(today, first, every),
				first,
				every,
			);
		} else {
			// The date of her latest pregnancy answer; older profiles fall back to onboarding.
			const asked = p.pregnancy.since
				? dayOf(p.pregnancy.since)
				: localDay(p.onboardedAt, p.tz);
			const first = asked + REMINDER_DAYS.pregnancy;
			const every = REMINDER_DAYS.pregnancy;
			add("pregnancy", asked, occurrence(today, first, every), first, every);
		}
	}
	return out;
}

/** Due and not dismissed: what Today shows. */
export function openReminders(
	p: HealthProfile,
	now: number,
	dismissed: Readonly<Partial<Record<ReminderKind, string>>>,
): Reminder[] {
	return dueReminders(p, now).filter((r) => dismissed[r.kind] !== r.key);
}
