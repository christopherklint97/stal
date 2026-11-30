// User-facing engine text in the current language (see src/i18n/locale.ts). English output
// stays exactly as before; Swedish numbers get a decimal comma.
import { currentLocale, tr } from "#/i18n/locale.ts";

export { tr };

export const isSv = () => currentLocale() === "sv";

/** A number as written in the current language: 82.5 → "82.5" / "82,5". */
export const num = (n: number | string): string =>
	isSv() ? String(n).replace(".", ",") : String(n);

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const GROUP_SV: Record<string, string> = {
	chest: "bröst",
	back: "rygg",
	shoulders: "axlar",
	quads: "framsida lår",
	hamstrings: "baksida lår",
	glutes: "säte",
	biceps: "biceps",
	triceps: "triceps",
	calves: "vader",
	abs: "mage",
};

/** A volume group's name; English keeps the raw key as before. */
export const groupName = (g: string, capital = false): string => {
	if (!isSv()) return g;
	const s = GROUP_SV[g] ?? g;
	return capital ? cap(s) : s;
};

// Definite form: "belastar knät".
const REGION_SV: Record<string, string> = {
	knee: "knät",
	hip: "höften",
	back: "ryggen",
	shoulder: "axeln",
	elbow: "armbågen",
	wrist: "handleden",
	ankle: "fotleden",
	neck: "nacken",
	whole_body: "hela kroppen",
};

/** A pain-flag region; English keeps the raw key as before. */
export const regionName = (r: string): string =>
	isSv() ? (REGION_SV[r] ?? r) : r;

// Programme session titles from the templates (src/engine/comeback.ts).
const SESSION_SV: Record<string, string> = {
	"Full body A": "Helkropp A",
	"Full body B": "Helkropp B",
	"Full body C": "Helkropp C",
	"Upper 1": "Överkropp 1",
	"Upper 2": "Överkropp 2",
	"Lower 1": "Underkropp 1",
	"Lower 2": "Underkropp 2",
	Upper: "Överkropp",
	Lower: "Underkropp",
	Push: "Push",
	Pull: "Pull",
	Legs: "Ben",
	"Push A": "Push A",
	"Push B": "Push B",
	"Pull A": "Pull A",
	"Pull B": "Pull B",
	"Legs A": "Ben A",
	"Legs B": "Ben B",
};

/** A template session title in the current language. */
export const sessionTitle = (t: string): string =>
	isSv() ? (SESSION_SV[t] ?? t) : t;
