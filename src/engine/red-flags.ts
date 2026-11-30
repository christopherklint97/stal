// Red-flag pre-check on the user's own words (02 §7). It runs on every chat message before the
// model sees it, and on any user-written text (exercise names) before the weekly review prompt.
// Deterministic keyword rules, deliberately over-inclusive: a false positive costs one canned
// message, a false negative could cost an injury. On a red hit the model is not called; the user
// sees a fixed, non-diagnostic "see a doctor / physio" message and the region gets a red pain
// flag that blocks added load. Milder pain mentions (amber) still reach the model, with a note,
// and block load increases for the region. Wording follows 02 §7: never diagnose, never say
// "train through it", never give rehab protocols.
//
// English and Swedish rules both run on every text. Two more fixed replies, also without a
// model call: self-harm or suicidal statements get a supportive message with Swedish crisis
// lines (Mind Självmordslinjen 90101, 112, 1177; checked against 1177.se), and pregnancy
// warning signs (research 05 §5.4: ACOG 2020, Mottola 2018) get "stop, contact your midwife
// or 1177, 112 if severe". The crisis reply never carries training content or pain flags.
import { currentLocale, tr } from "#/i18n/locale.ts";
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

/** Which fixed reply an urgent result gets. */
export type RedFlagKind = "crisis" | "pregnancy" | "medical";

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
	/** crisis (self-harm), pregnancy warning signs, or other medical; null below "stop". */
	kind: RedFlagKind | null;
};

/**
 * Swedish patterns: JavaScript's `\b` only knows ASCII letters, so "knä" or "yrsel" need a
 * Unicode-aware boundary. `\b` in these sources becomes one.
 */
const W = "[\\p{L}\\p{N}_]";
const sv = (source: string) =>
	new RegExp(
		source.replaceAll("\\b", `(?:(?<!${W})(?=${W})|(?<=${W})(?!${W}))`),
		"u",
	);

const REGION_WORDS: [Region, RegExp][] = [
	["knee", /\bknee(?:s|cap)?\b|\bpatell/],
	["hip", /\bhips?\b|\bgroin\b/],
	["back", /\b(?:lower |upper |mid )?back\b|\bspine\b|\blumbar\b/],
	["shoulder", /\bshoulders?\b|\brotator\b/],
	["elbow", /\belbows?\b/],
	["wrist", /\bwrists?\b|\bhands?\b|\bfingers?\b/],
	["ankle", /\bankles?\b|\bachilles\b|\bfeet\b|\bfoot\b|\bcalf\b|\bcalves\b/],
	["neck", /\bneck\b/],
	["knee", sv("\\bknä|\\bmenisk|\\bkorsband")],
	["hip", sv("\\bhöft|\\bljumsk")],
	["back", sv("\\b(?:länd|kors|övre |nedre )?rygg(?!säck)|\\bdiskbråck")],
	["shoulder", sv("\\baxel|\\baxl(?:ar|arna|en|ade)\\b|\\brotatorkuff")],
	["elbow", sv("\\barmbåg")],
	[
		"wrist",
		sv("\\bhandled|\\bhand(?:en|er|erna)?\\b|\\bfing(?:er|ret|rar|rarna)\\b"),
	],
	[
		"ankle",
		sv(
			"\\bfotled|\\bvrist|\\bhälsena|\\bfot(?:en|sula)?\\b|\\bfötter|\\bvad(?:en|orna|muskel)",
		),
	],
	["neck", sv("\\bnack(?:e|en)\\b|\\bnackspärr")],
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
	[
		"chest_pain",
		sv(
			"\\bbröstsmärt|\\bbröstsmärta|\\bont i bröstet|\\bsmärta i bröstet|\\btryck (?:över|i) bröstet|\\bbröstet (?:gör ont|värker|trycker|stramar)",
		),
	],
	["fainting", sv("\\bsvimm|\\btupp(?:a|ade|at) av|\\bsvartnade för ögonen")],
	[
		"palpitations",
		sv(
			"\\bhjärtklappning|\\boregelbund(?:en|na) (?:puls|hjärtslag)|\\bhjärtat (?:rusar|rusade|slår oregelbundet|hoppar över)",
		),
	],
	[
		"breathless",
		sv(
			"\\b(?:kan|kunde) inte andas|\\bandnöd|\\bsvårt att andas|\\bfår inte luft|\\bfick inte luft",
		),
	],
	[
		"dizzy",
		sv("\\byr(?:sel|seln|selkänsla)?\\b|\\bsnurrar för mig|\\bsnurrade"),
	],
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
	[
		"numbness",
		sv("\\bdomn(?:ing|ingar|ar|ade|ad)\\b|\\bbortdomnad|\\bkänselbortfall"),
	],
	[
		"tingling",
		sv("\\bstickningar|\\bpirr(?:ar|ade|ningar|igt)?\\b|\\bmyrkrypningar"),
	],
	["radiating", sv("\\bstrål(?:ar|ade|ande) (?:ut|ner|ned)")],
	[
		"sharp_pain",
		sv(
			"\\bhuggande|\\bhugger till|\\bskarp (?:smärta|värk)|\\bstickande smärta",
		),
	],
	["swelling", sv("\\bsvull(?:en|et|na|nad|nade|nat)\\b")],
	[
		"locking",
		sv(
			"\\blåser sig|\\blåste sig|\\bviker sig|\\bvek sig|\\bger vika|\\bgav vika",
		),
	],
	[
		"pop",
		sv(
			"\\b(?:hörde|kände) (?:ett|en) (?:knak|knäpp|smäll|pop)|\\bsmall till|\\bknäppte till",
		),
	],
	[
		"night_pain",
		sv(
			"\\bvärk på natten|\\bväcker mig|\\bvaknar av (?:smärta|värk)|\\bnattlig värk",
		),
	],
	[
		"weakness",
		sv("\\bplötslig(?:t)? (?:svag|kraftlös)|\\bkan inte (?:lyfta|greppa|höja)"),
	],
];

/**
 * Self-harm or suicidal statements (research 05 §6.4). Over-inclusive on purpose and not
 * subject to negation: a false positive costs one kind message. Drill names ("suicide sprints")
 * are excluded.
 */
const CRISIS: RegExp[] = [
	/\b(?:kill|hurt|harm|cut) myself\b|\bsuicid(?!es\b|e (?:sprint|run|drill|squat)s?\b)|\bself[- ]?harm|\bend (?:it all|my life)\b|\btake my (?:own )?life\b|\b(?:want|wanna|going) to die\b|\bdon'?t want to (?:live|be alive|be here|exist)\b|\bno reason to live\b|\bbetter off dead\b|\bwish i (?:was|were) dead\b/,
	sv(
		"\\bsjälvmord|\\bsuicid(?!es\\b|e (?:sprint|run|drill|squat))|\\bta (?:mitt|mitt eget) liv|\\bta livet av mig|\\bvill (?:inte leva|dö)\\b|\\borkar inte leva|\\bskada mig själv|\\bskär mig\\b|\\bvill inte finnas|\\bbättre om jag var död|\\bvill inte vara med längre",
	),
];

/** Pregnancy context: some warning signs only mean something together with it. */
const PREGNANCY_CONTEXT: RegExp[] = [
	/\bpregnan|\bmidwife\b|\btrimester\b|\bbump\b|\bthe baby\b|\bmy baby\b|\bf(?:o)?etus\b|\bdue date\b/,
	sv(
		"\\bgravid|\\bbarnmorsk|\\btrimester|\\bbebis|\\bfostr|\\bfoster|\\bmvc\\b|\\bbf-datum|\\bberäknat förlossning",
	),
];

/** Stop-and-contact signs in pregnancy (ACOG 2020, Mottola 2018; research 05 §5.4). */
const PREGNANCY: [string, RegExp, "always" | "context"][] = [
	[
		"reduced_fetal_movement",
		/\breduced (?:fetal |foetal |baby )?movements?\b|\b(?:baby|fetus)(?:'s)? (?:is )?(?:moving|kicking) less\b|\bfewer kicks\b|\bless fetal movement/,
		"always",
	],
	[
		"reduced_fetal_movement",
		sv(
			"\\b(?:minskade|mindre) fosterrörelser|\\b(?:bebisen|barnet|fostret) (?:rör sig|sparkar) (?:mindre|inte)|\\bkänner inte (?:bebisen|barnet|några sparkar)",
		),
		"always",
	],
	[
		"bleeding",
		/\bvaginal bleeding\b|\bbleeding from (?:the|my) vagina\b/,
		"always",
	],
	[
		"bleeding",
		sv("\\bvaginal blödning|\\bblöd(?:ning|ningar|er) från slidan"),
		"always",
	],
	["bleeding", /\bbleed(?:ing)?\b|\bspotting\b/, "context"],
	["bleeding", sv("\\bblöd(?:ning|ningar|er|it|de)\\b"), "context"],
	[
		"fluid_leak",
		/\b(?:fluid|water) (?:is )?leak(?:ing|s)?\b|\bleaking fluid\b|\bwaters? (?:broke|breaking|have broken)\b/,
		"context",
	],
	[
		"fluid_leak",
		sv(
			"\\bvattnet (?:har )?gått|\\bfostervatten|\\bläcker vätska|\\bvätska (?:läcker|rinner)",
		),
		"context",
	],
	["contractions", /\bcontractions?\b/, "context"],
	["contractions", sv("\\bsammandragningar|\\bvärkar\\b"), "context"],
	[
		"calf_pain",
		/\bcalf (?:pain|swelling|is swollen)\b|\bswollen calf\b|\bpain in (?:my|the) calf\b/,
		"context",
	],
	[
		"calf_pain",
		sv(
			"\\bont i vaden|\\bsvullen vad|\\bvadsmärta|\\bsmärta i vaden|\\bvaden är svullen",
		),
		"context",
	],
	[
		"breathless_at_rest",
		/\b(?:breathless|out of breath|short of breath) (?:at rest|before)\b/,
		"context",
	],
	[
		"breathless_at_rest",
		sv("\\bandfådd (?:i vila|innan|redan före)"),
		"context",
	],
];

/** Pain on a 0–10 scale at or above this is a stop (the task: "pain ≥ 7/10"). */
export const PAIN_STOP_SCORE = 7;

const PAIN_WORDS = [
	/\b(?:pain|painful|hurts?|hurting|ache|aches|aching|sore|tweak(?:ed)?|injur(?:y|ed))\b/,
	sv(
		"\\bont\\b|\\bsmärt|\\bvärk(?:er|ande)?\\b|\\bsträckning|\\bskad(?:a|ad|at|ade)\\b|\\bömm?(?:a|ar)?\\b",
	),
];
const PAIN_SCORE = /\b(\d{1,2})\s*(?:\/|out of|av)\s*10\b/g;
const NEGATION =
	/\b(?:no|not|without|never|zero|none|inte|ingen|inget|inga|utan|aldrig|noll)\b(?:\s+\S+){0,3}\s*$/;
// Ordinary training soreness is not a flag (02 §7: DOMS is expected after a layoff).
const DOMS = [
	/\b(?:doms|muscle soreness|sore muscles|normal soreness|just sore)\b/,
	sv("\\bträningsvärk|\\bbara (?:öm|stel)\\b|\\bvanlig ömhet"),
];

const anyMatch = (res: RegExp[], text: string) => res.some((r) => r.test(text));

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
		if (out.includes(rule)) continue;
		const g = new RegExp(re.source, `${re.flags}g`);
		for (const m of text.matchAll(g)) {
			if (!negated(text, m.index ?? 0)) {
				out.push(rule);
				break;
			}
		}
	}
	return out;
}

export const URGENT_MESSAGE_EN =
	"Stop training for today. Chest pain, fainting, a racing or irregular heartbeat, dizziness or unusual breathlessness need medical attention: call your local emergency number if it is severe or happening now, otherwise contact a doctor today. I can't assess this, and I won't adjust your plan around it until you've been checked.";

export const urgentMessage = () =>
	tr({
		en: URGENT_MESSAGE_EN,
		sv: "Avbryt träningen för i dag. Bröstsmärta, svimning, hjärtklappning eller oregelbunden puls, yrsel och ovanlig andnöd behöver kollas av vården: ring 112 om det är allvarligt eller händer just nu, annars kontakta vården i dag, till exempel via 1177. Jag kan inte bedöma det här och ändrar inte din plan kring det förrän du har blivit undersökt.",
	});

/** Self-harm or suicidal statements: support and crisis lines, no training content. */
export const crisisMessage = () =>
	tr({
		en: "That sounds really heavy, and I'm glad you said it. You don't have to carry this alone. If you're thinking about ending your life or harming yourself, call Mind's Självmordslinjen on 90101 or chat at mind.se. If you're in immediate danger, call 112. You can also call 1177 for advice on where to get care. If you can, talk to someone you trust today.",
		sv: "Det låter riktigt tungt, och jag är glad att du säger det. Du behöver inte bära det här ensam. Om du tänker på att ta ditt liv eller skada dig själv: ring Självmordslinjen (Mind) på 90101 eller chatta via mind.se. Om det är akut, ring 112. Du kan också ringa 1177 för råd om var du kan få hjälp. Prata gärna med någon du litar på redan i dag.",
	});

/** Pregnancy warning signs (research 05 §5.4): stop, contact the midwife or 1177, 112 if severe. */
export const pregnancyMessage = () =>
	tr({
		en: "Stop exercising for now. In pregnancy, bleeding, leaking fluid, regular painful contractions, calf pain or swelling, breathlessness before exertion, chest pain, dizziness or the baby moving less need checking: contact your midwife or call 1177 now, and call 112 if it's severe. I won't plan any training around this.",
		sv: "Avbryt träningen nu. Under graviditeten behöver blödning, vätska som läcker, regelbundna smärtsamma sammandragningar, smärta eller svullnad i vaden, andfåddhet redan före ansträngning, bröstsmärta, yrsel eller att bebisen rör sig mindre kollas upp: kontakta din barnmorska eller ring 1177 nu, och ring 112 om det är allvarligt. Jag planerar ingen träning kring det här.",
	});

const REGION_SV: Record<Region, string> = {
	knee: "knät",
	hip: "höften",
	back: "ryggen",
	shoulder: "axeln",
	elbow: "armbågen",
	wrist: "handleden",
	ankle: "foten",
	neck: "nacken",
	whole_body: "kroppen",
};

export function stopMessage(regions: readonly Region[]): string {
	const specific = regions.length > 0 && !regions.includes("whole_body");
	const where = specific ? ` around your ${regions.join(" and ")}` : "";
	if (currentLocale() === "sv") {
		const kring = specific
			? ` kring ${regions.map((r) => REGION_SV[r]).join(" och ")}`
			: "";
		return `Det låter som något som bör undersökas i stället för att tränas igenom. Avbryt övningar som framkallar det och kontakta läkare eller fysioterapeut om besvären${kring}. Jag kan inte ställa diagnos, så jag föreslår inga övningar för det. Jag har pausat ökad belastning för ${kring ? "det området" : "det"} i din plan tills du tar bort flaggan i Inställningar.`;
	}
	return `That sounds like something to get checked rather than train through. Stop any exercise that brings it on, and see a doctor or physiotherapist about the symptoms${where}. I can't diagnose it, so I won't suggest exercises for it. I've paused load increases for ${where ? "that area" : "it"} in your plan until you clear the flag in Settings.`;
}

export function checkRedFlags(input: string): RedFlagResult {
	const text = input.toLowerCase().replace(/[’`]/g, "'");
	const regions = regionsIn(text);
	const hits: RedFlagHit[] = [];

	const crisis = anyMatch(CRISIS, text);
	if (crisis) hits.push({ level: "urgent", rule: "self_harm", region: null });

	const pregnant = anyMatch(PREGNANCY_CONTEXT, text);
	const pregnancyRules = PREGNANCY.filter(
		([, , need]) => need === "always" || pregnant,
	).map(([rule, re]) => [rule, re] as [string, RegExp]);
	const pregnancyHits = firstHit(text, pregnancyRules);
	for (const rule of pregnancyHits)
		hits.push({
			level: "urgent",
			rule: `pregnancy_${rule}`,
			region: "whole_body",
		});

	for (const rule of firstHit(text, URGENT))
		hits.push({ level: "urgent", rule, region: "whole_body" });

	const hasPainWord = anyMatch(PAIN_WORDS, text) && !anyMatch(DOMS, text);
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
		const m = PAIN_WORDS.map((r) => r.exec(text)).find(Boolean);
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
		// The crisis reply is about the person, not the plan: no pain flag.
		if (h.rule === "self_harm") continue;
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
		message: crisis
			? crisisMessage()
			: pregnancyHits.length
				? pregnancyMessage()
				: level === "urgent"
					? urgentMessage()
					: level === "stop"
						? stopMessage(redRegions)
						: null,
		kind: crisis
			? "crisis"
			: pregnancyHits.length
				? "pregnancy"
				: level === "urgent" || level === "stop"
					? "medical"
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
