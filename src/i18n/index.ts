// UI strings live in message files (en.ts, sv.ts); components read them with useT(). The
// language is per user: the stored choice from the server, else the browser's. Engine and
// server text follows the same language through src/i18n/locale.ts.
import { useSyncExternalStore } from "react";
import { en } from "./en.ts";
import {
	currentLocale,
	intlLocale,
	isLocale,
	type Locale,
	pickLocale,
	setLocaleResolver,
} from "./locale.ts";
import { sv } from "./sv.ts";

export type Messages = typeof en;

const MESSAGES: Record<Locale, Messages> = { en, sv };
const KEY = "stal-locale";

let locale: Locale = initialLocale();
const listeners = new Set<() => void>();
// In the browser, engine and shared text follow the UI language. On the server this module is
// loaded too (the router imports it for the app shell), but there the language is the signed-in
// user's (src/server/context.ts): never take that over.
if (typeof window !== "undefined") setLocaleResolver(() => locale);

function browserLocale(): Locale {
	if (typeof navigator === "undefined") return "en";
	return pickLocale(
		navigator.languages?.length ? navigator.languages : [navigator.language],
	);
}

function initialLocale(): Locale {
	try {
		const v =
			typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
		if (isLocale(v)) return v;
	} catch {}
	return browserLocale();
}

/**
 * Switch the UI language. `stored` is the user's saved choice (null = follow the browser);
 * the last effective language is remembered on the device so the next start doesn't flash.
 */
export function applyLocale(stored: Locale | null): void {
	const next = stored ?? browserLocale();
	try {
		localStorage.setItem(KEY, next);
	} catch {}
	if (typeof document !== "undefined") document.documentElement.lang = next;
	if (next === locale) return;
	locale = next;
	nf.clear();
	for (const l of listeners) l();
}

export function getLocale(): Locale {
	return locale;
}

export function useLocale(): Locale {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		() => locale,
		() => "en",
	);
}

export function useT(): Messages {
	return MESSAGES[useLocale()];
}

/** Messages outside React (toasts from plain functions). */
export function messages(): Messages {
	return MESSAGES[currentLocale()];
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
	const key = `${locale}:${maxFraction}`;
	let f = nf.get(key);
	if (!f) {
		f = new Intl.NumberFormat(intlLocale(locale), {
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
	) => new Intl.DateTimeFormat(intlLocale(locale), o).format(ms),
	time: (ms: number) =>
		new Intl.DateTimeFormat(intlLocale(locale), {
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
