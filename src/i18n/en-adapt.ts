// "How your plan adapts": the rules engine and the AI coach, what each does and when it runs.
export const adapt = {
	title: "How your plan adapts",
	subtitle:
		"Fixed rules decide every number. The AI coach only explains and drafts.",
	weekTitle: "How your week adapts",
	open: "How your plan adapts: details",
	details: "Details",
	back: "Back to Today",
	unavailable: "Needs a connection to show the latest.",
	rules: {
		title: "Rules engine",
		what: "Runs after every workout. No AI: the same fixed rules every time, on your phone and on the server.",
		lastRan: "Last ran {when}, after {title}",
		short: "Ran {when} · {n|1 change|# changes} for next time",
		shortNone: "Ran {when} · no changes for next time",
		neverRan: "Hasn't run yet. It runs after your first finished workout.",
		next: "Next: after your next workout ({day})",
		nextAny: "Next: after your next workout",
		decided: "What it set for next time",
		live: "Worked out now: this workout finished before Stål kept a log.",
		checks: "Checks after that workout",
		week: "Programme: week {week} of {weeks} · {phase}",
		ramp: "Comeback ramp-in, week {week} of {of}: loads are held back on purpose.",
		rampRest: "Ramp-in: shorter rests (at most 2 min / 90 s / 60 s).",
		reactiveDeload: "This week is a deload: the signals agreed.",
		deloadNo: "Deload: not needed ({n} of {of} signals agree; it takes 2).",
		deloadYes:
			"Deload: suggested, {n} of {of} signals agree. It's your call on Today.",
		deloadDismissed:
			"Deload: {n} of {of} signals agree, but you dismissed it this week.",
		deloadBlocked: {
			deload_now:
				"Deload: {n} of {of} signals agree, and this week already is one.",
			ramp_in:
				"Deload: {n} of {of} signals agree, but not during the comeback ramp-in.",
			recent_deload:
				"Deload: {n} of {of} signals agree, but the last deload was under 2 weeks ago.",
		},
		plateauNone: "Plateaus: none.",
		plateaus: "Plateau: {names}. Fixes are on Today as drafts you review.",
		readinessLow:
			"Readiness: low at the start, so that workout was trimmed (at most one set or 5 %).",
		readinessNormal: "Readiness: normal.",
		readinessNone: "Readiness: no check-in.",
		sets: "{n|1 set|# sets}",
		reps: "{n} reps",
		older: "Your latest workout had no lifting, so this is from {title}.",
	},
	ai: {
		title: "AI coach",
		what: "Optional. It rephrases the engine's numbers in the weekly review and drafts changes in chat. It never changes your plan by itself: the rules check every draft and nothing applies until you approve it.",
		whatHealth:
			"Optional. It answers your questions in chat and can draft changes. It never changes your week by itself: the rules check every draft and nothing applies until you approve it.",
		on: "On",
		off: "Off",
		offNoKey:
			"Off: this server has no AI key. Everything else works without it.",
		weekly: "Weekly review",
		weeklyAuto: "Automatic, Mondays from 06:00, for the week before",
		weeklyManual: "Only when you ask",
		nextReview: "Next automatic review: {when}",
		dueNow: "Due now: it runs within the hour.",
		lastRun: "Last AI run: {task}, {when}",
		lastRunFailed: "Last AI run: {task}, {when} (didn't finish)",
		lastRunRunning: "AI running now: {task}, started {when}",
		neverRun:
			"The AI hasn't run for you yet. It runs only when you ask the coach, write a review, or on Mondays once the weekly review is on.",
		neverRunHealth:
			"The AI hasn't run for you yet. It runs only when you ask the coach.",
		neverRunShort: "Hasn't run yet",
		task: {
			weekly_review: "weekly review",
			coach_chat: "coach chat",
		} as Record<string, string>,
		lastReview: "Last review: {when}, {kind}",
		reviewKind: {
			ai: "summary written by the AI",
			facts: "engine facts only",
		},
		spend: "This month: {cost} of {cap}",
		capReached: "The shared budget is used up until next month.",
		runReview: "Run review now",
		turnOnWeekly: "Turn on weekly review",
		turnedOn: "Weekly review is on: Mondays from 06:00, for the week before.",
		ask: "Ask the coach",
		drafts: "{n|1 draft|# drafts} waiting for you",
		shortOff: "Off",
		shortManual: "On · review when you ask",
		shortAsk: "On · only when you ask the coach",
		shortAuto: "Weekly review {when}",
		shortLast: "last ran {when}",
		shortRunning: "running now",
	},
	health: {
		title: "Your week",
		what: "Fixed rules (no AI) plan your week and adjust it when you check in, log an activity or finish a session.",
		whatNoCheckin:
			"Fixed rules (no AI) plan your week and adjust it when you log an activity or finish a session.",
		last: "Last adjusted {when}",
		never: "Nothing logged yet. It adjusts from your first session.",
		next: "Next: when you finish {item}",
		nextAny: "Next: when you next log something",
		nextCheckin: "or check in tomorrow",
		thisWeek: "Why this week looks like it does",
		short: "Adjusted {when}",
	},
	source: {
		rules: "Rules",
		ai: "AI",
		rulesLabel: "From the rules engine (no AI)",
		aiLabel: "Written by the AI coach",
		info: "Who decides what",
		infoRules:
			"Rules: Stål's engine. Fixed, tested rules decide every load, rep target, deload, plateau fix and readiness trim. They run after every workout, also offline.",
		infoRulesHealth:
			"Rules: Stål's engine. Fixed rules plan your week, choose each exercise's level from how it felt and offer gentler options on low days.",
		infoAi:
			"AI: the optional coach. It answers questions, rewrites the weekly review's numbers in plain words and drafts changes. Drafts go through the rules and wait for your approval.",
		infoAiHealth:
			"AI: the optional coach. It answers questions and drafts changes. Drafts go through the rules and wait for your approval.",
		infoSafety:
			"Pain and warning signs are checked by fixed rules before any AI call, and those notes are never written by the AI.",
		loads: "Loads and reasons: rules engine, no AI.",
		review: "Every number here comes from the engine. The AI only words it.",
	},
	history: {
		title: "What changed for next time",
		note: "Set by the rules engine when you finished. No AI.",
		none: "Nothing to change: no completed lifting sets.",
		edited:
			"Worked out again from your edited sets. The log keeps what was decided when you finished.",
		editedSnapshot:
			"Decided when you finished. Edits made since aren't shown here; your next workout uses them.",
	},
};
