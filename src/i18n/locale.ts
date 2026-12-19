// The language engine and server text is produced in. Shared code (src/engine, the coach)
// calls `tr({ en, sv })`; who decides the language is plugged in once: the server reads the
// signed-in user's setting from the request context, the phone uses the UI language.
export const LOCALES = ["en", "sv"] as const;
export type Locale = (typeof LOCALES)[number];

export const isLocale = (v: unknown): v is Locale =>
	typeof v === "string" && (LOCALES as readonly string[]).includes(v);

let resolver: () => Locale = () => "en";

/** Plug in who decides the language; returns the one it replaces (tests put it back). */
export function setLocaleResolver(fn: () => Locale): () => Locale {
	const before = resolver;
	resolver = fn;
	return before;
}

export const currentLocale = (): Locale => resolver();

/** Pick the current language's text. */
export function tr(text: Record<Locale, string>): string {
	return text[resolver()];
}

/** "sv-SE,sv;q=0.9,en;q=0.8" or navigator.languages → the first supported language. */
export function pickLocale(
	preferred: readonly (string | undefined)[] | string | null | undefined,
): Locale {
	const list =
		typeof preferred === "string"
			? preferred.split(",").map((p) => p.split(";")[0]?.trim() ?? "")
			: (preferred ?? []);
	for (const tag of list) {
		if (typeof tag !== "string") continue;
		const base = tag.toLowerCase().split("-")[0];
		if (isLocale(base)) return base;
	}
	return "en";
}

/** Intl locale for dates and numbers. */
export const intlLocale = (l: Locale) => (l === "sv" ? "sv-SE" : "en-GB");
