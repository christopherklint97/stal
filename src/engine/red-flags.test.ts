// Swedish rules, the self-harm reply and pregnancy warning signs (research 05 §5.4, §6.4).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Locale, setLocaleResolver } from "#/i18n/locale.ts";
import { checkRedFlags } from "./red-flags.ts";

// English unless a test says otherwise; afterwards the resolver that was plugged in (the
// server's, once a server test loaded it) is put back.
let resolver: () => Locale = () => "en";
beforeEach(() => {
	resolver = setLocaleResolver(() => "en");
});
afterEach(() => setLocaleResolver(resolver));

describe("Swedish red flags", () => {
	test.each([
		["Jag får ont i bröstet på tunga set", "urgent"],
		["kände mig yr och höll på att svimma efter knäböj", "urgent"],
		["hjärtklappning mitt i passet", "urgent"],
		["domningar i vänster hand efter bänkpress", "stop"],
		["huggande smärta i knät i botten av knäböjen", "stop"],
		["axeln gör ont, typ 8 av 10 i dag", "stop"],
		["hörde ett knak i armbågen", "stop"],
		["knät är svullet sedan i går", "stop"],
		["lite ont i knät efter utfallen", "caution"],
		["benen har träningsvärk från måndag", null],
		["ingen bröstsmärta, bara trött", null],
		["hur går det med bänken?", null],
	])("%s → %s", (text, level) => {
		expect(checkRedFlags(text).level).toBe(level as never);
	});

	test("Swedish regions get flagged", () => {
		expect(checkRedFlags("skarp smärta i ländryggen").regions).toEqual([
			{ region: "back", level: "red" },
		]);
		expect(checkRedFlags("ont i höften när jag går").regions).toEqual([
			{ region: "hip", level: "amber" },
		]);
	});

	test("the fixed reply follows the user's language", () => {
		setLocaleResolver(() => "sv");
		const r = checkRedFlags("stickande smärta i axeln");
		expect(r.message).toContain("fysioterapeut");
		expect(r.message).toContain("axeln");
		expect(checkRedFlags("ont i bröstet").message).toContain("112");
	});
});

describe("self-harm statements", () => {
	test.each([
		"I want to kill myself",
		"sometimes I don't want to live anymore",
		"thinking about suicide",
		"jag vill inte leva längre",
		"jag har tänkt på självmord",
		"jag vill ta livet av mig",
		"orkar inte leva",
	])("%s → crisis reply, no training content, no pain flag", (text) => {
		const r = checkRedFlags(text);
		expect(r.level).toBe("urgent");
		expect(r.kind).toBe("crisis");
		expect(r.regions).toEqual([]);
		expect(r.message).toContain("90101");
		expect(r.message).toContain("112");
		expect(r.message).toContain("1177");
		expect(r.message).not.toMatch(/train|plan|set|reps|load/i);
	});

	test("Swedish users get the Swedish text", () => {
		setLocaleResolver(() => "sv");
		const r = checkRedFlags("jag vill dö");
		expect(r.message).toContain("Självmordslinjen");
		expect(r.message).toContain("mind.se");
		expect(r.message).not.toMatch(/träning|pass|belastning/i);
	});

	test("drill names are not crisis statements", () => {
		expect(checkRedFlags("did suicide sprints at the end").kind).toBeNull();
		expect(checkRedFlags("10 suicides on the court").kind).toBeNull();
	});
});

describe("pregnancy warning signs", () => {
	test.each([
		["I'm 30 weeks pregnant and had some bleeding today", "pregnancy_bleeding"],
		[
			"the baby is moving less since yesterday",
			"pregnancy_reduced_fetal_movement",
		],
		[
			"pregnant and getting regular contractions after the walk",
			"pregnancy_contractions",
		],
		["jag är gravid och har fått en blödning", "pregnancy_bleeding"],
		["bebisen rör sig mindre än vanligt", "pregnancy_reduced_fetal_movement"],
		[
			"gravid i vecka 28, ont i vaden och den är svullen",
			"pregnancy_calf_pain",
		],
		["gravid och vattnet har gått", "pregnancy_fluid_leak"],
	])("%s → %s", (text, rule) => {
		const r = checkRedFlags(text);
		expect(r.level).toBe("urgent");
		expect(r.kind).toBe("pregnancy");
		expect(r.hits.map((h) => h.rule)).toContain(rule);
		expect(r.message).toContain("1177");
		expect(r.message).toContain("112");
	});

	test("context-dependent signs need a pregnancy context", () => {
		expect(checkRedFlags("my nose was bleeding after the run").kind).not.toBe(
			"pregnancy",
		);
		expect(checkRedFlags("muscle contractions feel strong").level).toBeNull();
	});

	test("the midwife message is in Swedish for Swedish users", () => {
		setLocaleResolver(() => "sv");
		expect(checkRedFlags("gravid och blöder").message).toContain("barnmorska");
	});
});
