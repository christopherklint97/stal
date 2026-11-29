// UI strings live in message files (en.ts); components read them with useT(). Adding a
// language = another file of the same shape plus a locale switch here.
import { en } from "./en.ts";

export type Messages = typeof en;

const MESSAGES: Record<string, Messages> = { en };
const LOCALE = "en";
const INTL_LOCALE = "en-GB";

export function useT(): Messages {
	return MESSAGES[LOCALE];
}

/** Replace `{name}` placeholders; `{n|one|other}` picks a plural form ("#" = the number). */
export function format(
	template: string,
	vars: Record<string, string | number>,
): string {
	return template.replace(
		/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g,
		(whole, key: string, one?: string, other?: string) => {
			const value = vars[key];
			if (value === undefined) return whole;
			if (one !== undefined && other !== undefined)
				return (Number(value) === 1 ? one : other).replace("#", String(value));
			return String(value);
		},
	);
}

const nf = new Map<string, Intl.NumberFormat>();
function numberFormat(maxFraction: number) {
	const key = String(maxFraction);
	let f = nf.get(key);
	if (!f) {
		f = new Intl.NumberFormat(INTL_LOCALE, {
			maximumFractionDigits: maxFraction,
		});
		nf.set(key, f);
	}
	return f;
}

export const fmt = {
	/** 82.5 → "82.5", 80 → "80". */
	kg: (n: number | null | undefined) =>
		n == null ? "–" : numberFormat(2).format(n),
	int: (n: number) => numberFormat(0).format(Math.round(n)),
	date: (
		ms: number,
		o: Intl.DateTimeFormatOptions = {
			weekday: "short",
			day: "numeric",
			month: "short",
		},
	) => new Intl.DateTimeFormat(INTL_LOCALE, o).format(ms),
	time: (ms: number) =>
		new Intl.DateTimeFormat(INTL_LOCALE, {
			hour: "2-digit",
			minute: "2-digit",
		}).format(ms),
	/** 95 → "1:35". */
	clock: (seconds: number) => {
		const s = Math.max(0, Math.round(seconds));
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
	},
	/** Elapsed minutes "42 min" or "1 h 05 min". */
	duration: (ms: number) => {
		const m = Math.max(0, Math.round(ms / 60_000));
		return m < 60
			? `${m} min`
			: `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
	},
};
