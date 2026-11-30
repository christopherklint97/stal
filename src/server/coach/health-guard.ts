// Output checks for the Health & energy voice (research 05 §6.5): no training jargon unless she
// asked for detailed terms, and none of the pressure phrases the tone rules forbid. A hit gets
// one rewrite from the model; if that still fails, the words are swapped for the plain ones so
// the reply never reaches her with them. Also the fixed referral notes for persistent low
// energy or mood (§6.4), shown once per conversation without the model writing them.
import type { WellnessFlag } from "#/engine/health/checkin.ts";
import { tr } from "#/i18n/locale.ts";

/** The research doc's jargon check, plus the Swedish spellings. */
export const JARGON =
	/\b(RIR|RPE|e1RM|1RM|hypertrophy|hypertrofi|mesocycle|mesocykel|deload|volume)\b/i;

/** Pressure, guilt and hype the tone rules rule out (EN and SV). */
export const PRESSURE =
	/\b(no excuses|crush(?:ing)? it|beast mode|no pain,? no gain|push through|you missed|you failed|inga ursäkter|ingen smärta,? ingen vinst|kör hårt|du missade|du misslyckades)(?![\p{L}])/iu;

/** What a health reply must not contain; empty when it's fine. */
export function healthHits(text: string, detailed: boolean): string[] {
	const hits: string[] = [];
	if (!detailed)
		for (const m of text.matchAll(new RegExp(JARGON.source, "gi")))
			hits.push(m[0]);
	for (const m of text.matchAll(new RegExp(PRESSURE.source, "giu")))
		hits.push(m[0]);
	return [...new Set(hits.map((h) => h.toLowerCase()))];
}

/** The rewrite request after a hit (sent as a user turn, not stored). */
export const rewriteRequest = (hits: string[]) =>
	`Rewrite your last reply for this user without these words or phrases: ${hits.join(", ")}. Use the plain words from your rules (effort easy / good / hard, reps left in the tank, lighter week, getting stronger, next step) and the same warm, brief tone. Keep every number and fact. Reply with the rewritten text only.`;

const PLAIN: [RegExp, { en: string; sv: string }][] = [
	[/\bRIR\b/gi, { en: "reps left in the tank", sv: "reps kvar att ge" }],
	[/\bRPE\b/gi, { en: "effort", sv: "ansträngning" }],
	[/\b(e1RM|1RM)\b/gi, { en: "strength", sv: "styrka" }],
	[
		/\b(hypertrophy|hypertrofi)\b/gi,
		{ en: "getting stronger", sv: "bli starkare" },
	],
	[/\b(mesocycle|mesocykel)\b/gi, { en: "block", sv: "period" }],
	[/\bdeload\b/gi, { en: "lighter week", sv: "lättare vecka" }],
	[/\bvolume\b/gi, { en: "amount of training", sv: "mängd träning" }],
];

/** Last resort after a failed rewrite: swap jargon for the plain words, drop pressure phrases. */
export function plainWords(text: string, detailed: boolean): string {
	let out = text;
	if (!detailed) for (const [re, w] of PLAIN) out = out.replace(re, tr(w));
	return out
		.replace(new RegExp(PRESSURE.source, "giu"), "")
		.replace(/ {2,}/g, " ")
		.replace(/\s+([.,!?])/g, "$1")
		.replace(/[,;]+([.!?])/g, "$1")
		.replace(/^[,;.!?\s]+/, "")
		.trim();
}

/** Fixed referral notes (§6.4): never diagnostic, never a cause, the plan stays light. */
export function referralNote(flags: readonly WellnessFlag[]): string | null {
	const energy = flags.includes("PERSISTENT_LOW_ENERGY");
	const mood = flags.includes("PERSISTENT_LOW_MOOD");
	if (!energy && !mood) return null;
	const parts: string[] = [];
	if (energy)
		parts.push(
			tr({
				en: "You've felt low on energy most days for two weeks. Tiredness has many possible causes, and some are easy to check. It's worth talking to your doctor or vårdcentral. Meanwhile the plan keeps things light.",
				sv: "Du har känt dig låg på energi de flesta dagarna i två veckor. Trötthet kan ha många orsaker, och en del är lätta att kolla. Det är värt att prata med din vårdcentral. Under tiden håller planen det lätt.",
			}),
		);
	if (mood)
		parts.push(
			tr({
				en: "Your mood has been low most days for two weeks. That's worth talking to someone about: your doctor or vårdcentral, or call 1177 for advice on where to get help.",
				sv: "Ditt humör har varit lågt de flesta dagarna i två veckor. Det är värt att prata med någon om: din vårdcentral, eller ring 1177 för råd om var du kan få hjälp.",
			}),
		);
	return parts.join("\n\n");
}
