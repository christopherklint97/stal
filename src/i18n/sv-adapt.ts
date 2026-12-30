// "Så anpassas din plan": regelmotorn och AI-coachen, vad de gör och när de körs.
import type { Messages } from "./index.ts";

export const adapt: Messages["adapt"] = {
	title: "Så anpassas din plan",
	subtitle:
		"Fasta regler bestämmer varje siffra. AI-coachen förklarar och föreslår bara.",
	weekTitle: "Så anpassas din vecka",
	open: "Så anpassas din plan: detaljer",
	details: "Detaljer",
	back: "Tillbaka till I dag",
	unavailable: "Behöver uppkoppling för att visa det senaste.",
	rules: {
		title: "Regelmotorn",
		what: "Körs efter varje pass. Ingen AI: samma fasta regler varje gång, i telefonen och på servern.",
		lastRan: "Kördes senast {when}, efter {title}",
		short: "Kördes {when} · {n|1 ändring|# ändringar} till nästa gång",
		shortNone: "Kördes {when} · inga ändringar till nästa gång",
		neverRan: "Har inte körts än. Den körs efter ditt första avslutade pass.",
		next: "Nästa: efter ditt nästa pass ({day})",
		nextAny: "Nästa: efter ditt nästa pass",
		decided: "Det här satte den till nästa gång",
		live: "Beräknat nu: passet avslutades innan Stål sparade en logg.",
		checks: "Kontroller efter passet",
		week: "Program: vecka {week} av {weeks} · {phase}",
		ramp: "Comeback-upptrappning, vecka {week} av {of}: vikterna hålls nere med flit.",
		rampRest: "Upptrappning: kortare vila (högst 2 min / 90 s / 60 s).",
		reactiveDeload: "Den här veckan är en deload: signalerna var överens.",
		deloadNo:
			"Deload: behövs inte ({n} av {of} signaler är överens; det krävs 2).",
		deloadYes:
			"Deload: föreslås, {n} av {of} signaler är överens. Du bestämmer på I dag.",
		deloadDismissed:
			"Deload: {n} av {of} signaler är överens, men du avböjde den den här veckan.",
		deloadBlocked: {
			deload_now:
				"Deload: {n} av {of} signaler är överens, och den här veckan är redan en deload.",
			ramp_in:
				"Deload: {n} av {of} signaler är överens, men inte under comeback-upptrappningen.",
			recent_deload:
				"Deload: {n} av {of} signaler är överens, men senaste deloaden var för mindre än 2 veckor sedan.",
		},
		plateauNone: "Platåer: inga.",
		plateaus: "Platå: {names}. Åtgärder finns på I dag som utkast du granskar.",
		readinessLow:
			"Dagsform: låg vid start, så passet kortades (högst ett set eller 5 %).",
		readinessNormal: "Dagsform: normal.",
		readinessNone: "Dagsform: ingen incheckning.",
		sets: "{n|1 set|# set}",
		reps: "{n} reps",
		older: "Ditt senaste pass hade inga lyft, så det här gäller {title}.",
	},
	ai: {
		title: "AI-coach",
		what: "Valfri. Den formulerar om motorns siffror i veckosammanfattningen och föreslår ändringar i chatten. Den ändrar aldrig din plan själv: reglerna kontrollerar varje utkast och inget gäller förrän du godkänner det.",
		whatHealth:
			"Valfri. Den svarar på dina frågor i chatten och kan föreslå ändringar. Den ändrar aldrig din vecka själv: reglerna kontrollerar varje utkast och inget gäller förrän du godkänner det.",
		on: "På",
		off: "Av",
		offNoKey: "Av: servern har ingen AI-nyckel. Allt annat fungerar utan den.",
		weekly: "Veckosammanfattning",
		weeklyAuto: "Automatisk, måndagar från 06:00, för veckan innan",
		weeklyManual: "Bara när du ber om den",
		nextReview: "Nästa automatiska sammanfattning: {when}",
		dueNow: "Dags nu: den körs inom en timme.",
		lastRun: "AI kördes senast: {task}, {when}",
		lastRunFailed: "AI kördes senast: {task}, {when} (blev inte klar)",
		lastRunRunning: "AI körs nu: {task}, startade {when}",
		neverRun:
			"AI:n har inte körts för dig än. Den körs bara när du frågar coachen, skriver en sammanfattning, eller på måndagar när veckosammanfattningen är på.",
		neverRunHealth:
			"AI:n har inte körts för dig än. Den körs bara när du frågar coachen.",
		neverRunShort: "Har inte körts än",
		task: {
			weekly_review: "veckosammanfattning",
			coach_chat: "coachchatt",
		},
		lastReview: "Senaste sammanfattning: {when}, {kind}",
		reviewKind: {
			ai: "text skriven av AI:n",
			facts: "bara motorns fakta",
		},
		spend: "Den här månaden: {cost} av {cap}",
		capReached: "Den gemensamma budgeten är slut till nästa månad.",
		runReview: "Skriv sammanfattning nu",
		turnOnWeekly: "Slå på veckosammanfattning",
		turnedOn:
			"Veckosammanfattningen är på: måndagar från 06:00, för veckan innan.",
		ask: "Fråga coachen",
		drafts: "{n|1 utkast|# utkast} väntar på dig",
		shortOff: "Av",
		shortManual: "På · sammanfattning när du ber om den",
		shortAsk: "På · bara när du frågar coachen",
		shortAuto: "Veckosammanfattning {when}",
		shortLast: "kördes senast {when}",
		shortRunning: "körs nu",
	},
	health: {
		title: "Din vecka",
		what: "Fasta regler (ingen AI) planerar din vecka och justerar den när du checkar in, loggar en aktivitet eller avslutar ett pass.",
		whatNoCheckin:
			"Fasta regler (ingen AI) planerar din vecka och justerar den när du loggar en aktivitet eller avslutar ett pass.",
		last: "Justerades senast {when}",
		never: "Inget loggat än. Den justeras från ditt första pass.",
		next: "Nästa: när du är klar med {item}",
		nextAny: "Nästa: när du loggar något nästa gång",
		nextCheckin: "eller checkar in i morgon",
		thisWeek: "Därför ser veckan ut så här",
		short: "Justerades {when}",
	},
	source: {
		rules: "Regler",
		ai: "AI",
		rulesLabel: "Från regelmotorn (ingen AI)",
		aiLabel: "Skrivet av AI-coachen",
		info: "Vem bestämmer vad",
		infoRules:
			"Regler: Ståls motor. Fasta, testade regler bestämmer varje vikt, repsmål, deload, platååtgärd och dagsformsjustering. De körs efter varje pass, även offline.",
		infoRulesHealth:
			"Regler: Ståls motor. Fasta regler planerar din vecka, väljer nivå för varje övning utifrån hur det kändes och ger lugnare alternativ på dåliga dagar.",
		infoAi:
			"AI: den valfria coachen. Den svarar på frågor, skriver om veckosammanfattningens siffror med vanliga ord och föreslår ändringar. Utkasten går genom reglerna och väntar på ditt godkännande.",
		infoAiHealth:
			"AI: den valfria coachen. Den svarar på frågor och föreslår ändringar. Utkasten går genom reglerna och väntar på ditt godkännande.",
		infoSafety:
			"Smärta och varningstecken kontrolleras av fasta regler före varje AI-anrop, och de texterna skrivs aldrig av AI:n.",
		loads: "Vikter och skäl: regelmotorn, ingen AI.",
		review: "Varje siffra här kommer från motorn. AI:n formulerar bara.",
	},
	history: {
		title: "Det här ändrades till nästa gång",
		note: "Satt av regelmotorn när du avslutade. Ingen AI.",
		none: "Inget att ändra: inga avklarade lyftset.",
		edited:
			"Beräknat om utifrån seten du ändrade. Loggen behåller det som bestämdes när du avslutade.",
		editedSnapshot:
			"Bestämt när du avslutade. Ändringar efter det visas inte här; nästa pass använder dem.",
	},
};
