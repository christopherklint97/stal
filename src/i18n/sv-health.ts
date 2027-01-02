// Målet Hälsa & energi (research 05): introduktion, I dag, veckan, incheckningar, aktiviteter
// och loggning på vanlig svenska.
import type { Messages } from "./index.ts";

export const health: Messages["health"] = {
	goal: {
		title: "Vad är ditt mål?",
		intro: "Det styr hur appen planerar din vecka. Du kan ändra det senare.",
		strength: "Styrka först",
		strengthBody:
			"Skivstångsprogram som bygger styrka, med belastning och e1RM.",
		health: "Hälsa & energi",
		healthBody:
			"Korta styrkepass, promenader och rörlighet hemma eller på gymmet. Vanliga ord, inga siffror att jaga.",
	},
	onboarding: {
		title: "Skapa din plan",
		step: "Steg {n} av {total}",
		next: "Nästa",
		back: "Tillbaka",
		skip: "Hoppa över",
		finish: "Skapa min plan",
		saving: "Sparar …",
		saveFailed: "Kunde inte spara. Kontrollera anslutningen och försök igen.",
		optional: "Frivilligt",
		yes: "Ja",
		no: "Nej",
		screen: {
			title: "En snabb hälsokoll",
			intro:
				"Sju ja/nej-frågor från hälsoformuläret PAR-Q+. De ställer ingen diagnos; de avgör hur försiktigt planen börjar.",
			q: {
				heart:
					"Har en läkare någon gång sagt att du har en hjärtsjukdom eller högt blodtryck?",
				chest_pain:
					"Får du ont i bröstet i vila, i vardagen eller när du är aktiv?",
				dizziness:
					"Har du tappat balansen på grund av yrsel, eller svimmat, under de senaste 12 månaderna?",
				chronic: "Har du någon annan diagnostiserad kronisk sjukdom?",
				medication: "Tar du receptbelagd medicin för en kronisk sjukdom?",
				joint:
					"Har du besvär med skelett, leder eller mjukdelar som kan förvärras av fysisk aktivitet?",
				supervised:
					"Har en läkare sagt att du bara ska träna under medicinsk övervakning?",
			},
			urgentTitle: "Prata med en läkare först",
			urgentBody:
				"Prata med en läkare innan du börjar. Har du ont i bröstet just nu, ring 112.",
			assessed: "Jag har undersökts och en läkare har sagt att jag kan träna",
			blockedNote:
				"Ingen plan skapas förrän du har undersökts. Du kan bocka i det senare under Inställningar.",
			clearedQ:
				"Har en läkare eller annan vårdpersonal sagt att det är okej för dig att träna?",
			cleared: { yes: "Ja", no: "Nej", unsure: "Vet inte" },
			clearedNote: "Bra. Följ de begränsningar du har fått.",
			lightNote:
				"Hör med din läkare eller vårdcentral; de kan skriva ut fysisk aktivitet på recept (FaR). Tills dess är planen lätt: promenader i lugnt tempo, rörlighet och lätt styrka.",
			regionsQ: "Var sitter besvären?",
			regionsHint:
				"Övningar för det området börjar på lättaste nivån och blir bara svårare när du säger att det känns bra.",
			attribution: "Frågorna bygger på PAR-Q+ (PAR-Q+ Collaboration).",
		},
		regions: {
			knee: "Knä",
			hip: "Höft",
			back: "Rygg",
			shoulder: "Axel",
			elbow: "Armbåge",
			wrist: "Handled",
			ankle: "Fotled",
			neck: "Nacke",
		},
		pregnancy: {
			title: "Graviditet",
			q: "Är du gravid, eller har du fött barn under de senaste 12 månaderna?",
			none: "Nej",
			pregnant: "Gravid",
			postpartum: "Har fött barn",
			undisclosed: "Vill inte svara",
			due: "Beräknat datum (frivilligt)",
			since: "Förlossningsdatum",
			pregnantNote:
				"Träning rekommenderas vid de flesta graviditeter, men din barnmorska på MVC eller din läkare bör bekräfta vad som passar dig. Planen håller måttlig ansträngning, undviker hopp och ryggliggande och lägger inte till löpning.",
			postpartumNote:
				"Stäm av med din barnmorska eller läkare vid efterkontrollen innan du börjar med styrka och löpning igen. En bäckenbottenfysioterapeut kan hjälpa om du har läckage, tyngdkänsla eller smärta.",
		},
		age: {
			title: "Ålder",
			q: "Vilken åldersgrupp tillhör du?",
			skip: "Vill inte svara",
		},
		activity: {
			title: "Hur aktiv är du nu?",
			daysQ:
				"Hur många dagar i veckan har du den senaste månaden varit minst måttligt aktiv, till exempel promenerat i rask takt?",
			minutesQ: "Hur många minuter de dagarna?",
			strengthQ: "Hur många dagar i veckan styrketränar du?",
			strength: { 0: "Ingen", 1: "1", 2: "2 eller fler" },
			walkQ: "Kan du gå i rask takt i 30 minuter utan att stanna?",
			walk: { yes: "Ja", unsure: "Vet inte", no: "Nej" },
		},
		equipment: {
			title: "Utrustning",
			q: "Vad har du hemma?",
			items: {
				bands: "Gummiband",
				dumbbells: "Hantlar",
				kettlebell: "Kettlebell",
				pullup_bar: "Chinsstång",
				step: "Steppbräda eller trappa",
				chair: "Stadig stol eller soffa",
				mat: "Matta",
			},
			bandsQ: "Dina gummiband, lätt till tungt",
			dumbbellsQ: "Hantelvikter (kg)",
			dumbbellsHint: "Kommaseparerat, t.ex. 4, 6, 8",
			kettlebellsQ: "Kettlebellvikter (kg)",
			gymQ: "Går du till ett gym?",
			gym: {
				never: "Aldrig",
				occasionally: "Ibland",
				regularly: "Regelbundet",
			},
		},
		bands: {
			light: "Lätt",
			medium: "Medel",
			heavy: "Tungt",
			xheavy: "Extra tungt",
		},
		start: {
			title: "Vad klarar du i dag?",
			intro:
				"Bocka i det du kan göra med bra teknik och ändå ha 3–4 kvar. Då börjar du på rätt nivå, med hantlar om du har några. Osäker? Lämna tomt, så börjar det lättare.",
			canDo: {
				squat: "15 långsamma knäböj",
				push: "10 armhävningar på knä",
				hinge: "12 bäckenlyft på ett ben, per sida",
				lunge: "10 bakåtutfall per ben",
				core: "Plankan på knä i 30 sekunder",
				pull: "10 enarmsrodd med 10 kg, per arm",
			},
			focusQ: "Vad ska styrkepassen lägga mest tid på?",
			focus: { whole: "Hela kroppen", glutes: "Ben och rumpa först" },
			focusHint:
				"Ben och rumpa hör till kroppens största muskler och gör mycket av jobbet i trappor, när du lyfter och när du går. Regelbunden träning ger ofta mer energi, vilket du än väljer. Rygg och bröst är med varje vecka.",
			careful:
				"Vid graviditet, tiden efter en förlossning, smärta eller en lätt plan börjar allt försiktigt ändå.",
		},
		schedule: {
			title: "Din vecka",
			daysQ: "Vilka dagar kan du oftast träna?",
			minutesQ: "Minuter per pass",
			minutes: { 20: "10–20", 30: "20–30", 45: "30–45", 60: "45+" },
			gymDaysQ: "Vilka dagar är gymdagar?",
			gymNoDay: "Ingen gymdag är vald, så alla pass planeras för hemma.",
			tenMinuteQ: "Skulle en 10-minutersversion hjälpa på stressiga dagar?",
		},
		prefs: {
			title: "Vad du tycker om",
			likesQ: "Vad gillar du?",
			dislikesQ: "Något du hellre slipper?",
			modality: {
				walking: "Promenader",
				running: "Löpning",
				cycling: "Cykling",
				swimming: "Simning",
				dancing: "Dans",
				hiking: "Vandring",
				yoga: "Yoga eller pilates",
				team_sports: "Lagsport",
			},
			floorQ: "Går det bra att ta sig ner på golvet och upp igen?",
			jumpQ: "Går det bra att hoppa där du bor?",
			outdoorQ: "Ute eller inne?",
			outdoor: { outdoor: "Ute", indoor: "Inne", both: "Båda" },
			runPathQ:
				"Vill du jobba mot att springa 5 km, med start i intervaller av gång och löpning?",
			runPathNote:
				"Planen börjar med promenader; gång–löpning kommer när promenaderna känns lätta.",
		},
		checkin: {
			title: "Daglig incheckning",
			q: "En snabb koll på energi, humör och sömn, tio sekunder. När?",
			daily: "Varje dag",
			before: "Bara före träning",
			off: "Av",
		},
		cues: {
			title: "När och var",
			intro:
				"Den som bestämmer när och var håller oftare i träningen. Du kan ändra det när som helst.",
			session: "Styrka {label}",
			day: "Dag",
			time: "Tid",
			place: "Var",
			placePlaceholder: "t.ex. vardagsrummet",
		},
		privacy: {
			title: "Dina uppgifter",
			owner:
				"Ägaren driver servern och dess säkerhetskopior och kan därför tekniskt sett läsa databasen.",
			minimal:
				"Hälsosvaren är frivilliga och sparas som enkla ja/nej med datum. Ändra eller radera dem när du vill under Inställningar.",
			coach:
				"Om du använder AI-coachen skickas dina meddelanden och en sammanfattning av träningen till modellleverantören, utan att sparas där. Planen fungerar utan coachen.",
			detailedQ: "Visa träningstermer (RIR, set, volym)?",
			detailedHint: "Av betyder att allt står på vanlig svenska.",
		},
	},
	weekday: ["mån", "tis", "ons", "tors", "fre", "lör", "sön"],
	weekdayLong: [
		"måndag",
		"tisdag",
		"onsdag",
		"torsdag",
		"fredag",
		"lördag",
		"söndag",
	],
	today: {
		nextUp: "Nästa pass",
		start: "Starta",
		shortVersion: "Kort version · {n} min",
		logIt: "Logga",
		skip: "Hoppa över den här veckan",
		unskip: "Lägg tillbaka",
		allDone: "Veckan är klar. Allt extra är en bonus.",
		strengthTitle: "Styrka {label}",
		gymTitle: "Gym helkropp",
		mobilityTitle: "Rörlighet",
		minutes: "{n} min",
		exercises: "{n|# övning|# övningar}",
		circuit: "Cirkel · {n|# varv|# varv}",
		keepSome:
			"Sluta varje set när du orkar 2–3 till. Du ska ha krafter kvar efter passet.",
		gymWhy:
			"De stora musklerna i ben och höfter gör mycket av jobbet i trappor, när du lyfter och när du går. Därför kommer de först.",
		restDay:
			"Benen fick jobba hårt i går, så i dag är det vila. En promenad eller lite rörlighet går bra.",
		suggested: "Förslag: {day}",
		today: "I dag",
		why: "Varför",
		welcomeBack:
			"Välkommen tillbaka. I dag blir det 10-minutersversionen: att komma igång igen är det som räknas.",
		blockedTitle: "Prata med en läkare först",
		blockedBody:
			"Du svarade ja på bröstsmärta eller yrsel. Prata med en läkare innan du börjar; har du ont i bröstet just nu, ring 112. När du har undersökts bockar du i det under Inställningar, så kommer planen.",
		lightNote:
			"Lätt plan tills en läkare eller annan vårdpersonal har sagt att träning är okej.",
		pregnancyNote:
			"Graviditetsplan: måttlig ansträngning, inga hopp och inget ryggliggande. Stäm av med din barnmorska.",
		postpartumNote:
			"De första veckorna efter förlossningen: promenader, lätt styrka och bäckenbotten. Ingen löpning eller hopp än.",
		runSetupTitle: "Redo för gång–löpning?",
		runSetupBody:
			"Fyra snabba tester startar planen för gång–löpning. Tills dess består veckan av promenader.",
		runOpen: "Öppna löpplanen",
		runCheckinDue: "Smärtkontroll väntar",
		walkInstead: "Promenera i stället",
		onboard: "Skapa din plan för Hälsa & energi",
		onboardBody: "Svara på några frågor och få din första vecka.",
	},
	reminders: {
		rescreen: {
			title: "Årlig hälsokoll",
			body: "Det har gått ett år sedan du svarade på hälsofrågorna. Gå igenom dem igen så att planen fortsätter passa dig.",
			action: "Gå igenom frågorna",
		},
		light: {
			title: "Två veckor i den lätta planen",
			body: "Om en läkare eller annan vårdpersonal har sagt att träning är okej: uppdatera dina svar så öppnas hela planen. Eller gå igenom hälsofrågorna igen.",
			action: "Uppdatera mina svar",
		},
		pregnancy: {
			title: "Graviditetsuppdatering",
			body: "Stämmer ditt svar om graviditeten fortfarande? En koll var fjärde vecka gör att planen fortsätter passa dig.",
			action: "Kolla mitt svar",
		},
		birth: {
			title: "Ditt beräknade datum har passerat",
			body: "Planen följer graviditeten tills du uppdaterar den. Har bebisen kommit? Lägg in födelsedatumet så går planen över till de första veckorna efter förlossningen.",
			action: "Lägg in födelsedatumet",
		},
		dismiss: "Inte nu",
	},
	week: {
		title: "Den här veckan",
		done: "Klart",
		skipped: "Överhoppat",
		dropped: "Får inte plats i veckan",
		moveTo: "Flytta till",
		extra: "Extra",
		add: "Lägg till ett pass",
		addTitle: "Lägg till ett pass",
		addBody: "Utöver din vecka: passen du har planerat är kvar som de är.",
		addKind: "Pass",
		addDay: "Dag",
		addDo: "Lägg till",
		addFailed: "Det gick inte att lägga till. Försök igen när du är online.",
		addStrengthTaken: "Den dagen har redan ett styrkepass.",
		remove: "Ta bort",
	},
	targets: {
		title: "Veckans mål",
		movement: "Rörelse",
		strength: "Styrka",
		mobility: "Rörlighet",
		movementOf: "{done} / {target} min",
		countOf: "{done} / {target}",
		guideline:
			"Riktlinjen är 150 minuter i veckan; ditt mål byggs upp mot den.",
		minimum:
			"Ett kort styrkepass och några promenader är en riktig vecka, inget misslyckande.",
	},
	checkin: {
		title: "Hur mår du i dag?",
		energy: "Energi",
		mood: "Humör",
		sleep: "Sömn i natt",
		anchors: {
			energy: ["Helt slut", "Okej", "Full av energi"],
			mood: ["Mycket lågt", "Neutralt", "Mycket bra"],
			sleep: ["Mycket dålig", "Okej", "Toppen"],
		},
		ill: "Känner du dig sjuk?",
		illOptions: {
			none: "Nej",
			above_neck: "Förkyld",
			below_neck_or_fever: "Feber eller värk i kroppen",
		},
		save: "Spara",
		saved: "Incheckad",
		edit: "Ändra",
		summary: "Energi {energy} · Humör {mood} · Sömn {sleep}",
	},
	adjust: {
		low: "En tung dag. Här är snällare alternativ; välj det som känns rätt.",
		ill_light:
			"Med en förkylning går det bra med en lugn promenad om du känner för det. Vila går också bra.",
		ill_rest:
			"Med feber eller värk i kroppen vilar du i dag. Planen väntar på dig.",
		runIllLight:
			"Med en förkylning: håll löppasset lugnare och kortare, promenera i stället eller vila.",
		options: {
			as_planned: "Som planerat",
			short_easy: "10 minuter, lätt",
			easy_walk: "Lugn promenad, 10–20 min",
			easy_pace: "Samma tid, lugnt tempo",
			half_minutes: "Halva tiden",
			walk_only: "Bara promenad, samma tid",
			easy_run: "Lugnare, kortare löppass",
			rest: "Vila i dag",
		},
		rested: "Vila blir det. Vi ses i morgon.",
	},
	activity: {
		title: "Logga aktivitet",
		add: "Logga en promenad eller annan aktivitet",
		kind: "Aktivitet",
		kinds: {
			brisk_walk: "Rask promenad",
			easy_run: "Lugn löpning",
			walk_run: "Gång–löpning",
			cycling: "Cykling",
			swimming: "Simning",
			dancing: "Dans",
			hiking: "Vandring",
			stairs: "Trappor",
			other: "Annat",
		},
		minutes: "Minuter",
		intensity: "Hur jobbigt?",
		intensities: {
			easy: "Lugn promenad",
			moderate: "Kan prata, inte sjunga",
			vigorous: "Andfådd",
		},
		intensityHint:
			"Lugna promenader räknas inte mot målet; andfådda minuter räknas dubbelt.",
		save: "Spara",
		delete: "Ta bort",
		logged: "Loggat den här veckan",
	},
	flags: {
		PERSISTENT_LOW_ENERGY:
			"Du har känt dig energilös de flesta dagar i två veckor. Trötthet kan ha många orsaker, och vissa är lätta att kolla. Det är värt att prata med din läkare eller vårdcentral. Under tiden håller planen det lätt.",
		PERSISTENT_LOW_MOOD:
			"Ditt humör har varit lågt de flesta dagar i två veckor. Det är värt att prata med någon om: din läkare, en vårdcentral eller 1177 för råd.",
		ENERGY_TREND_LOW:
			"Din energi har varit lägre den här veckan, så planen ligger kvar i stället för att öka.",
	},
	pattern: {
		title: "Din energi",
		body: "Dagar efter att du rört på dig var din energi i snitt {after}; andra dagar {other}.",
		caveat: "Det visar ett mönster, inte ett orsakssamband.",
	},
	reasons: {
		START_BASE: "En lugn start, utifrån det du gör nu.",
		RAMP: "Lite mer rörelse än förra veckan.",
		HOLD: "Samma som förra veckan medan det sätter sig.",
		HOLD_ENERGY: "Ligger kvar: din energi har varit lägre på sistone.",
		RIGHT_SIZE:
			"Förra veckan var fullspäckad, så planen krympte för att passa.",
		REENTRY: "En lättare vecka för att komma igång igen.",
		MAINTENANCE: "En lätt vecka: två korta styrkepass och lugna promenader.",
		AEROBIC_VIA_EVERYDAY:
			"Promenader och vardagsrörelse räknas in i dina minuter.",
		MOBILITY_IN_COOLDOWN: "Rörligheten passar efter ett styrkepass.",
		RUN_PATH_AFTER_WALKING:
			"Gång–löpning börjar när 30 minuters rask promenad känns lätt.",
		RUN_PATH_RUNS:
			"Pass med gång–löpning från din löpplan ersätter några promenader.",
		RUN_PATH_HELD:
			"Gång–löpningen är pausad just nu; passen blir promenader lika långa.",
		DROP_MOBILITY: "Rörligheten ströks för att få plats den här veckan.",
		SHORTEN_AEROBIC: "Promenaderna kortades för att passa dagarna som är kvar.",
		STRENGTH_TO_SHORT: "Styrkan blev 10-minutersversionen för att få plats.",
		DROP_AEROBIC: "En promenad ströks för att passa dagarna som är kvar.",
		DROP_STRENGTH:
			"Ett styrkepass ströks; ett pass är fortfarande en bra vecka.",
		REST_AFTER_LEGS:
			"Ingen styrka dagen efter ett tungt benpass: ta en promenad, lite rörlighet eller vila.",
		NO_DAYS: "Inga träningsdagar kvar den här veckan.",
		SCREEN_BLOCKED: "Ingen plan förrän du har pratat med en läkare.",
		MODE_LIGHT: "Lätt plan tills du har fått klartecken.",
		MODE_PREGNANCY: "Graviditetsläge: måttlig ansträngning.",
		MODE_POSTPARTUM: "Tidigt efter förlossning: lätt ansträngning.",
	},
	progress: {
		CALIBRATE: "Första gången: hitta en nivå där några reps till vore lätta.",
		CALIBRATE_DOWN: "Ett steg lättare för att hitta din nivå.",
		CALIBRATE_UP: "En svårare variant för att hitta din nivå.",
		ADD_REP: "En repetition mer än förra gången.",
		ADD_TIME: "Fem sekunder längre än förra gången.",
		REPEAT: "Samma som förra gången.",
		ADD_LOAD: "En tyngre vikt.",
		NEXT_BAND: "Nästa gummiband.",
		NEXT_VARIATION: "En svårare variant: du har förtjänat den.",
		REP_CAP_20: "Upp till 20 repetitioner innan nästa steg.",
		SLOW_LOWERING: "Samma antal, men sänk långsamt (3 sekunder).",
		ADD_SET: "Ett set till.",
		TOP_OF_LADDER: "Du är högst upp på den här. Fortsätt så.",
		RUNG_TOO_HARD: "Ett steg lättare efter förra gången.",
		CONSERVATIVE: "Hålls lätt: bara repetitioner, inga svårare varianter än.",
		REENTRY: "Mjukstart efter ett uppehåll.",
		HOLD: "Ligger kvar den här veckan.",
		SWAPPED: "Varianten du valde i stället.",
		HARDER: "Den svårare varianten du bad om: hitta din nivå först.",
		FIND_WEIGHT:
			"Första gången handlar om att hitta vikten. Maskiner skiljer sig åt, så ändra fritt.",
		MORE_REPS: "Samma vikt, någon repetition till.",
		LESS_LOAD: "Lite lättare vikt efter förra gången.",
		EMPTY_BAR:
			"20 kg är den tomma stången, utan vikter. Börja där och känn efter.",
		BAR_TOO_HEAVY:
			"Stången var för tung förra gången, så här är samma lyft med hantlar. Vikten är per hand.",
		EASY_ELSEWHERE: "Lite mer: rörelsen kändes lätt på ett annat pass.",
		HARD_ELSEWHERE: "Lite lugnare: rörelsen kändes tung på ett annat pass.",
	},
	effort: {
		q: "Hur kändes det?",
		easy: "Lätt",
		good: "Lagom",
		hard: "Tungt",
		couldnt_finish: "Orkade inte klart",
	},
	logger: {
		colSeconds: "Sekunder",
		colBand: "Band",
		colReps: "Reps",
		colKg: "kg",
		reps: "{min}–{max} reps",
		seconds: "{n} s",
		hold: "Håll {n} s",
		eachSide: "per sida",
		slow: "sänk långsamt (3 s)",
		pause: "paus i botten",
		inTank: "sluta med {n} kvar i tanken",
		rounds: "{n|# varv|# varv}",
		bandOf: "Band för set {n}",
		nextIn: "Sedan: {name}",
		secondsOf: "Sekunder för set {n}",
	},
	settings: {
		title: "Mål",
		current: "Nuvarande mål",
		editAnswers: "Ändra mina svar",
		switchToHealth: "Byt till Hälsa & energi",
		switchToStrength: "Byt till Styrka först",
		switchNote:
			"Din historik finns kvar. Planen under I dag ändras efter målet.",
		assessed: "Jag har undersökts av en läkare",
		detailed: "Visa träningstermer",
		startHint:
			"Dina svar om hur aktiv du är och vad du klarar avgör var varje övning börjar. Sedan följer planen det du loggar, och under ett pass finns en svårare variant i varje övnings meny.",
	},
	harder: {
		button: "Svårare variant",
		hint: "Ett steg upp, från och med nu",
		title: "Svårare variant",
		loading: "Letar fram nästa steg …",
		confirm: "{to} i stället för {from}, från och med nu.",
		firstTime:
			"Första gången handlar om att hitta din nivå: sluta medan det fortfarande känns bra och tryck sedan på hur det kändes. För tungt? Byt tillbaka till den lättare i övningens meny.",
		use: "Ta den svårare varianten",
		keep: "Behåll den nuvarande",
		done: "{name} från och med nu.",
		ok: "OK",
	},
};
