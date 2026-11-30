// Red-flag pre-check on the user's own words (02 §7). It runs on every chat message before the
// model sees it, and on any user-written text (exercise names) before the weekly review prompt.
// Deterministic keyword rules, deliberately over-inclusive: a false positive costs one canned
// message, a false negative could cost an injury. On a red hit the model is not called; the user
// sees a fixed, non-diagnostic "see a doctor / physio" message and the region gets a red pain
// flag that blocks added load. Milder pain mentions (amber) still reach the model, with a note,
// and block load increases for the region. Wording follows 02 §7: never diagnose, never say
// "train through it", never give rehab protocols.
import type { Group } from "./comeback.ts";
import { GROUP_OF } from "./groups.ts";

export type Region =
	| "knee"
	| "hip"
	| "back"
	| "shoulder"
	| "elbow"
	| "wrist"
	| "ankle"
	| "neck"
	| "whole_body";

export type FlagLevel = "urgent" | "stop" | "caution";

export type RedFlagHit = {
	level: FlagLevel;
	rule: string;
	region: Region | null;
};

export type RedFlagResult = {
	/** Highest level found; null when nothing matched. */
	level: FlagLevel | null;
	hits: RedFlagHit[];
	/** Regions to flag: urgent/stop → red, caution → amber. */
	regions: { region: Region; level: "red" | "amber" }[];
	/** Fixed reply for urgent/stop; null otherwise (the model answers). */
	message: string | null;
};

const REGION_WORDS: [Region, RegExp][] = [
	["knee", /\bknee(?:s|cap)?\b|\bpatell/],
	["hip", /\bhips?\b|\bgroin\b/],
	["back", /\b(?:lower |upper |mid )?back\b|\bspine\b|\blumbar\b/],
	["shoulder", /\bshoulders?\b|\brotator\b/],
	["elbow", /\belbows?\b/],
	["wrist", /\bwrists?\b|\bhands?\b|\bfingers?\b/],
	["ankle", /\bankles?\b|\bachilles\b|\bfeet\b|\bfoot\b|\bcalf\b|\bcalves\b/],
	["neck", /\bneck\b/],
];

/** Body-wide warning signs: stop training and get urgent help (02 §7 first bullet). */
const URGENT: [string, RegExp][] = [
	[
		"chest_pain",
		/\bchest (?:pain|pressure|tightness|hurts?)\b|\bpain in (?:my|the) chest\b/,
	],
	["fainting", /\bfaint(?:ed|ing)?\b|\bpass(?:ed)? out\b|\bblack(?:ed)? out\b/],
	[
		"palpitations",
		/\bpalpitations?\b|\bheart (?:racing|pounding|skipping)\b|\birregular heartbeat\b/,
	],
	[
		"breathless",
		/\b(?:can'?t|cannot|couldn'?t) (?:catch my )?breathe?\b|\bshort(?:ness)? of breath\b/,
	],
	["dizzy", /\bdizz(?:y|iness)\b|\blight-?headed\b/],
];

/** Stop the exercise and get it assessed (02 §7 second bullet). */
const STOP: [string, RegExp][] = [
	["numbness", /\bnumb(?:ness)?\b/],
	["tingling", /\btingl(?:e|es|ing)\b|\bpins and needles\b/],
	["radiating", /\b(?:radiat|shoot)(?:es|ing) (?:down|into|through)\b/],
	[
		"sharp_pain",
		/\bsharp\b[^.?!]{0,30}\bpain\b|\bpain\b[^.?!]{0,20}\bsharp\b|\bstabbing\b/,
	],
	["swelling", /\bswell(?:ing|ed|s)?\b|\bswollen\b/],
	[
		"locking",
		/\block(?:s|ed|ing)? up\b|\bgiv(?:es|ing) way\b|\bgave way\b|\bbuckl(?:ed|es|ing)\b/,
	],
	["pop", /\bheard a pop\b|\bfelt a pop\b|\bpopped\b|\bsnap(?:ped)?\b/],
	["night_pain", /\b(?:wakes?|woke) me\b|\bpain at night\b|\bnight pain\b/],
	[
		"weakness",
		/\bsudden(?:ly)? weak(?:ness)?\b|\bcan'?t (?:lift|raise|grip)\b/,
	],
];

/** Pain on a 0–10 scale at or above this is a stop (the task: "pain ≥ 7/10"). */
export const PAIN_STOP_SCORE = 7;

const PAIN_WORD =
	/\b(?:pain|painful|hurts?|hurting|ache|aches|aching|sore|tweak(?:ed)?|injur(?:y|ed))\b/;
const PAIN_SCORE = /\b(\d{1,2})\s*(?:\/|out of)\s*10\b/g;
const NEGATION = /\b(?:no|not|without|never|zero|none)\b(?:\s+\S+){0,3}\s*$/;
// Ordinary training soreness is not a flag (02 §7: DOMS is expected after a layoff).
const DOMS =
	/\b(?:doms|muscle soreness|sore muscles|normal soreness|just sore)\b/;

/** True when the match at `index` is preceded closely by a negation ("no chest pain"). */
function negated(text: string, index: number): boolean {
	const before = text.slice(Math.max(0, index - 30), index);
	return NEGATION.test(before);
}

function regionsIn(text: string): Region[] {
	return REGION_WORDS.filter(([, re]) => re.test(text)).map(([r]) => r);
}

function firstHit(text: string, rules: [string, RegExp][]): string[] {
	const out: string[] = [];
	for (const [rule, re] of rules) {
		const g = new RegExp(re.source, "g");
		for (const m of text.matchAll(g)) {
			if (!negated(text, m.index ?? 0)) {
				out.push(rule);
				break;
			}
		}
	}
	return out;
}

export const URGENT_MESSAGE =
	"Stop training for today. Chest pain, fainting, a racing or irregular heartbeat, dizziness or unusual breathlessness need medical attention: call your local emergency number if it is severe or happening now, otherwise contact a doctor today. I can't assess this, and I won't adjust your plan around it until you've been checked.";

export function stopMessage(regions: readonly Region[]): string {
	const where =
		regions.length > 0 && !regions.includes("whole_body")
			? ` around your ${regions.join(" and ")}`
			: "";
	return `That sounds like something to get checked rather than train through. Stop any exercise that brings it on, and see a doctor or physiotherapist about the symptoms${where}. I can't diagnose it, so I won't suggest exercises for it. I've paused load increases for ${where ? "that area" : "it"} in your plan until you clear the flag in Settings.`;
}

export function checkRedFlags(input: string): RedFlagResult {
	const text = input.toLowerCase().replace(/[’`]/g, "'");
	const regions = regionsIn(text);
	const hits: RedFlagHit[] = [];

	for (const rule of firstHit(text, URGENT))
		hits.push({ level: "urgent", rule, region: "whole_body" });

	const hasPainWord = PAIN_WORD.test(text) && !DOMS.test(text);
	for (const rule of firstHit(text, STOP)) {
		// Swelling/locking/pop need a body context; numbness/tingling always count.
		const needsRegion = ["swelling", "locking", "pop"].includes(rule);
		if (needsRegion && regions.length === 0 && !hasPainWord) continue;
		for (const region of regions.length ? regions : [null])
			hits.push({ level: "stop", rule, region });
	}

	for (const m of text.matchAll(PAIN_SCORE)) {
		const score = Number(m[1]);
		if (
			score >= PAIN_STOP_SCORE &&
			score <= 10 &&
			(hasPainWord || regions.length)
		)
			for (const region of regions.length ? regions : [null])
				hits.push({ level: "stop", rule: `pain_${score}_of_10`, region });
	}

	if (hits.length === 0 && hasPainWord && regions.length > 0) {
		const m = PAIN_WORD.exec(text);
		if (m && !negated(text, m.index))
			for (const region of regions)
				hits.push({ level: "caution", rule: "pain_mention", region });
	}

	const level: FlagLevel | null = hits.some((h) => h.level === "urgent")
		? "urgent"
		: hits.some((h) => h.level === "stop")
			? "stop"
			: hits.length
				? "caution"
				: null;
	const flagRegions = new Map<Region, "red" | "amber">();
	for (const h of hits) {
		const r = h.region ?? "whole_body";
		const lvl = h.level === "caution" ? "amber" : "red";
		if (flagRegions.get(r) !== "red") flagRegions.set(r, lvl);
	}
	const redRegions = [...flagRegions]
		.filter(([, l]) => l === "red")
		.map(([r]) => r);
	return {
		level,
		hits,
		regions: [...flagRegions].map(([region, l]) => ({ region, level: l })),
		message:
			level === "urgent"
				? URGENT_MESSAGE
				: level === "stop"
					? stopMessage(redRegions)
					: null,
	};
}

/** Muscles a region's flag covers, for blocking load on exercises that train them. */
export const REGION_MUSCLES: Record<Region, readonly string[]> = {
	knee: ["quadriceps", "hamstrings", "adductors", "abductors", "calves"],
	hip: ["glutes", "adductors", "abductors", "hamstrings"],
	back: ["lower back", "middle back", "lats"],
	shoulder: ["shoulders", "chest", "traps"],
	elbow: ["biceps", "triceps", "forearms"],
	wrist: ["forearms"],
	ankle: ["calves"],
	neck: ["neck", "traps"],
	whole_body: [],
};

/** Exercises that load the spine whatever their target muscles (squats, hinges, rows). */
const SPINAL_LOADING =
	/squat|deadlift|good_?morning|bent[_ ]over|clean|snatch|lunge/i;

/** Squats, hinges, bent-over rows, Olympic lifts and lunges load the spine. */
export const loadsSpine = (exerciseId: string) =>
	SPINAL_LOADING.test(exerciseId);

/** Does a flag on `region` cover this exercise? whole_body covers everything. */
export function regionCovers(
	region: Region,
	ex: { id: string; primary: readonly string[]; secondary: readonly string[] },
): boolean {
	if (region === "whole_body") return true;
	const ms = REGION_MUSCLES[region];
	if ([...ex.primary, ...ex.secondary].some((m) => ms.includes(m))) return true;
	return region === "back" && loadsSpine(ex.id);
}

/** Does a flag on `region` cover a volume group (any of the group's muscles)? */
export function regionCoversGroup(region: Region, group: Group): boolean {
	if (region === "whole_body") return true;
	return REGION_MUSCLES[region].some((m) => GROUP_OF[m] === group);
}

/** Red flags last a week unless cleared; amber a few days (design choice). */
export const RED_FLAG_DAYS = 7;
export const AMBER_FLAG_DAYS = 3;
