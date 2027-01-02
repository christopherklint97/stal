// The Health & energy goal (research 05): onboarding, Today, the week, check-ins, activities
// and the plain-language logger. Placeholders: {name}; plurals: {n|one|other}.

export const health = {
	goal: {
		title: "What's your goal?",
		intro: "This decides how the app plans your week. You can change it later.",
		strength: "Strength first",
		strengthBody:
			"Barbell programmes that build strength, with load and e1RM tracking.",
		health: "Health & energy",
		healthBody:
			"Short strength sessions, walking and mobility at home or the gym. Plain words, no numbers to chase.",
	},
	onboarding: {
		title: "Set up your plan",
		step: "Step {n} of {total}",
		next: "Next",
		back: "Back",
		skip: "Skip",
		finish: "Make my plan",
		saving: "Saving…",
		saveFailed: "Couldn't save. Check your connection and try again.",
		optional: "Optional",
		yes: "Yes",
		no: "No",
		screen: {
			title: "A quick health check",
			intro:
				"Seven yes/no questions, based on the PAR-Q+ health questionnaire. They aren't a diagnosis; they decide how carefully the plan starts.",
			q: {
				heart:
					"Has a doctor ever said you have a heart condition or high blood pressure?",
				chest_pain:
					"Do you feel pain in your chest at rest, during daily activities or when active?",
				dizziness:
					"Have you lost your balance from dizziness, or lost consciousness, in the past 12 months?",
				chronic: "Do you have another diagnosed chronic condition?",
				medication:
					"Do you take prescribed medication for a chronic condition?",
				joint:
					"Do you have a bone, joint or soft-tissue problem that activity could make worse?",
				supervised:
					"Has a doctor said you should only do medically supervised activity?",
			},
			urgentTitle: "Please talk to a doctor first",
			urgentBody:
				"Please talk to a doctor before starting. If you have chest pain right now, call 112.",
			assessed: "I've been assessed and a doctor said I can exercise",
			blockedNote:
				"There's no plan until you've been assessed. You can come back and tick this later in Settings.",
			clearedQ:
				"Has a doctor or other health professional said it's okay for you to exercise?",
			cleared: { yes: "Yes", no: "No", unsure: "Not sure" },
			clearedNote: "Good. Follow any limits you were given.",
			lightNote:
				"Check with your doctor or vårdcentral; in Sweden they can prescribe physical activity (FaR). Until then your plan stays light: comfortable walking, mobility and easy strength.",
			regionsQ: "Where is the problem?",
			regionsHint:
				"Exercises for that area start at the easiest step and only get harder when you say it's fine.",
			attribution: "Questions adapted from the PAR-Q+ (PAR-Q+ Collaboration).",
		},
		regions: {
			knee: "Knee",
			hip: "Hip",
			back: "Back",
			shoulder: "Shoulder",
			elbow: "Elbow",
			wrist: "Wrist",
			ankle: "Ankle",
			neck: "Neck",
		},
		pregnancy: {
			title: "Pregnancy",
			q: "Are you pregnant, or have you given birth in the last 12 months?",
			none: "No",
			pregnant: "Pregnant",
			postpartum: "Given birth",
			undisclosed: "Prefer not to say",
			due: "Due date (optional)",
			since: "Date of birth",
			pregnantNote:
				"Exercise is recommended for most pregnancies, but your midwife or doctor should confirm what's right for you. The plan keeps effort moderate, avoids jumping and lying on your back, and adds no running.",
			postpartumNote:
				"Check with your midwife or doctor at your postnatal check before returning to strength and running. A pelvic-floor physiotherapist can help if you have leaking, heaviness or pain.",
		},
		age: {
			title: "Age",
			q: "Which age group are you in?",
			skip: "Prefer not to say",
		},
		activity: {
			title: "How active are you now?",
			daysQ:
				"In the past month, on how many days a week did you do at least moderate activity, like a brisk walk?",
			minutesQ: "For how many minutes on those days?",
			strengthQ: "How many days a week do you do strength exercises?",
			strength: { 0: "None", 1: "1", 2: "2 or more" },
			walkQ: "Can you walk briskly for 30 minutes without stopping?",
			walk: { yes: "Yes", unsure: "Not sure", no: "No" },
		},
		equipment: {
			title: "Equipment",
			q: "What do you have at home?",
			items: {
				bands: "Resistance bands",
				dumbbells: "Dumbbells",
				kettlebell: "Kettlebell",
				pullup_bar: "Pull-up bar",
				step: "Step or stairs",
				chair: "Sturdy chair or sofa",
				mat: "Mat",
			},
			bandsQ: "Your bands, light to heavy",
			dumbbellsQ: "Dumbbell weights (kg)",
			dumbbellsHint: "Comma-separated, e.g. 4, 6, 8",
			kettlebellsQ: "Kettlebell weights (kg)",
			gymQ: "Do you go to a gym?",
			gym: {
				never: "Never",
				occasionally: "Sometimes",
				regularly: "Regularly",
			},
		},
		bands: {
			light: "Light",
			medium: "Medium",
			heavy: "Heavy",
			xheavy: "Extra heavy",
		},
		start: {
			title: "What can you do today?",
			intro:
				"Tick what you can do with good form and still have 3–4 left. That starts you at the right level, with dumbbells if you have them. Not sure? Leave it blank and it starts easier.",
			canDo: {
				squat: "15 slow squats",
				push: "10 push-ups on your knees",
				hinge: "12 single-leg glute bridges per side",
				lunge: "10 reverse lunges per leg",
				core: "A plank on your knees for 30 seconds",
				pull: "10 one-arm rows with 10 kg, per arm",
			},
			focusQ: "What should strength sessions spend most time on?",
			focus: { whole: "Whole body", glutes: "Legs and glutes first" },
			focusHint:
				"Your legs and glutes are among your biggest muscles and do much of the work on stairs, when you lift and when you walk. Regular training often gives you more energy, whichever you choose. Back and chest are in every week.",
			careful:
				"In pregnancy, after a birth, with pain or on a light plan, everything still starts gently.",
		},
		schedule: {
			title: "Your week",
			daysQ: "Which days can you usually train?",
			minutesQ: "Minutes per session",
			minutes: { 20: "10–20", 30: "20–30", 45: "30–45", 60: "45+" },
			gymDaysQ: "Which days are gym days?",
			gymNoDay: "No gym day is chosen, so every session is planned for home.",
			tenMinuteQ: "On busy days, would a 10-minute version help?",
		},
		prefs: {
			title: "What you enjoy",
			likesQ: "What do you like?",
			dislikesQ: "Anything you'd rather avoid?",
			modality: {
				walking: "Walking",
				running: "Running",
				cycling: "Cycling",
				swimming: "Swimming",
				dancing: "Dancing",
				hiking: "Hiking",
				yoga: "Yoga or pilates",
				team_sports: "Team sports",
			},
			floorQ: "Is getting down to the floor and up again okay?",
			jumpQ: "Is jumping okay where you live?",
			outdoorQ: "Outdoors or indoors?",
			outdoor: { outdoor: "Outdoors", indoor: "Indoors", both: "Both" },
			runPathQ:
				"Would you like to work toward running 5 km, starting with walk–run intervals?",
			runPathNote:
				"The plan starts with walking; walk–run comes once walking feels easy.",
		},
		checkin: {
			title: "Daily check-in",
			q: "A 10-second check of energy, mood and sleep. When?",
			daily: "Every day",
			before: "Only before workouts",
			off: "Off",
		},
		cues: {
			title: "When and where",
			intro:
				"People who decide when and where stick with it more often. You can change this anytime.",
			session: "Strength {label}",
			day: "Day",
			time: "Time",
			place: "Where",
			placePlaceholder: "e.g. living room",
		},
		privacy: {
			title: "Your data",
			owner:
				"The owner runs the server and its backups, so the owner can technically read the database.",
			minimal:
				"Health answers are optional and stored as simple yes/no flags with a date. Edit or delete them anytime in Settings.",
			coach:
				"If you use the AI coach, your messages and a summary of your training are sent to the model provider with no data retention. The plan works without it.",
			detailedQ: "Show training terms (RIR, sets, volume)?",
			detailedHint: "Off keeps everything in plain words.",
		},
	},
	weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
	weekdayLong: [
		"Monday",
		"Tuesday",
		"Wednesday",
		"Thursday",
		"Friday",
		"Saturday",
		"Sunday",
	],
	today: {
		nextUp: "Next up",
		start: "Start",
		shortVersion: "Short version · {n} min",
		logIt: "Log it",
		skip: "Skip this week",
		unskip: "Put it back",
		allDone: "That's the week done. Anything extra is a bonus.",
		strengthTitle: "Strength {label}",
		gymTitle: "Gym full body",
		mobilityTitle: "Mobility",
		minutes: "{n} min",
		exercises: "{n|# exercise|# exercises}",
		circuit: "Circuit · {n|# round|# rounds}",
		keepSome:
			"Stop each set when you could do 2–3 more. You should have energy left afterwards.",
		gymWhy:
			"The big leg and hip muscles do much of the work on stairs, when you lift and when you walk, so they come first.",
		restDay:
			"Your legs worked hard yesterday, so today is for rest. A walk or some mobility is fine.",
		suggested: "Suggested {day}",
		today: "Today",
		why: "Why this",
		welcomeBack:
			"Welcome back. Today is the 10-minute version: getting started again is the win.",
		blockedTitle: "Talk to a doctor first",
		blockedBody:
			"You answered yes to chest pain or dizziness. Please talk to a doctor before starting; if you have chest pain right now, call 112. When you've been assessed, tick it in Settings and your plan appears.",
		lightNote:
			"Light plan until a doctor or health professional says exercise is okay.",
		pregnancyNote:
			"Pregnancy plan: moderate effort, no jumping or lying on your back. Check with your midwife.",
		postpartumNote:
			"Early weeks after birth: walking, easy strength and pelvic-floor work. No running or jumping yet.",
		runSetupTitle: "Ready for walk–run?",
		runSetupBody:
			"Four quick checks start the walk–run plan. Until then your week stays walks.",
		runOpen: "Open the run plan",
		runCheckinDue: "Pain check due",
		walkInstead: "Walk instead",
		onboard: "Set up your Health & energy plan",
		onboardBody: "Answer a few questions and get your first week.",
	},
	reminders: {
		rescreen: {
			title: "Yearly health check",
			body: "It's been a year since you answered the health questions. Going through them again keeps your plan right for you.",
			action: "Review the questions",
		},
		light: {
			title: "Two weeks in the light plan",
			body: "If a doctor or health professional has said exercise is okay, update your answers and the full plan opens. Or go through the health questions again.",
			action: "Update my answers",
		},
		pregnancy: {
			title: "Pregnancy update",
			body: "Is your pregnancy answer still right? A check every four weeks keeps the plan right for you.",
			action: "Check my answer",
		},
		birth: {
			title: "Your due date has passed",
			body: "Your plan stays on the pregnancy settings until you update it. Has the baby arrived? Add the birth date and the plan moves on to the first weeks after birth.",
			action: "Add the birth date",
		},
		dismiss: "Not now",
	},
	week: {
		title: "This week",
		done: "Done",
		skipped: "Skipped",
		dropped: "No room this week",
		moveTo: "Move to",
		extra: "Extra",
		add: "Add a session",
		addTitle: "Add a session",
		addBody: "On top of your week: the sessions you planned stay as they are.",
		addKind: "Session",
		addDay: "Day",
		addDo: "Add it",
		addFailed: "Couldn't add it. Try again when you're online.",
		addStrengthTaken: "That day already has a strength session.",
		remove: "Remove",
	},
	targets: {
		title: "Weekly targets",
		movement: "Movement",
		strength: "Strength",
		mobility: "Mobility",
		movementOf: "{done} / {target} min",
		countOf: "{done} / {target}",
		guideline:
			"The guideline is 150 minutes a week; your target builds toward it.",
		minimum:
			"A short strength session and some walking is a real week, not a failure.",
	},
	checkin: {
		title: "How are you today?",
		energy: "Energy",
		mood: "Mood",
		sleep: "Sleep last night",
		anchors: {
			energy: ["Drained", "Okay", "Full of energy"],
			mood: ["Very low", "Neutral", "Very good"],
			sleep: ["Very poor", "Okay", "Great"],
		},
		ill: "Feeling ill?",
		illOptions: {
			none: "No",
			above_neck: "Head cold",
			below_neck_or_fever: "Fever or body aches",
		},
		save: "Save",
		saved: "Checked in",
		edit: "Change",
		summary: "Energy {energy} · Mood {mood} · Sleep {sleep}",
	},
	adjust: {
		low: "A low day. Here are gentler options; pick what feels right.",
		ill_light:
			"With a head cold, an easy walk is fine if you feel like it. Rest is fine too.",
		ill_rest:
			"With a fever or body aches, rest today. The plan will wait for you.",
		runIllLight:
			"With a head cold, keep the run easy and shorter, walk instead, or rest.",
		options: {
			as_planned: "As planned",
			short_easy: "10 minutes, easy",
			easy_walk: "Easy walk, 10–20 min",
			easy_pace: "Same time, easy pace",
			half_minutes: "Half the time",
			walk_only: "Walk only, same time",
			easy_run: "Easy, shorter run",
			rest: "Rest today",
		},
		rested: "Rest it is. See you tomorrow.",
	},
	activity: {
		title: "Log activity",
		add: "Log a walk or other activity",
		kind: "Activity",
		kinds: {
			brisk_walk: "Brisk walk",
			easy_run: "Easy run",
			walk_run: "Walk–run",
			cycling: "Cycling",
			swimming: "Swimming",
			dancing: "Dancing",
			hiking: "Hiking",
			stairs: "Stairs",
			other: "Other",
		},
		minutes: "Minutes",
		intensity: "How hard?",
		intensities: {
			easy: "Easy stroll",
			moderate: "Can talk, not sing",
			vigorous: "Out of breath",
		},
		intensityHint:
			"Easy strolling doesn't count toward the target; out-of-breath minutes count double.",
		save: "Save",
		delete: "Delete",
		logged: "Logged this week",
	},
	flags: {
		PERSISTENT_LOW_ENERGY:
			"You've felt low on energy most days for two weeks. Tiredness has many possible causes, and some are easy to check. It's worth talking to your doctor or vårdcentral. Meanwhile the plan keeps things light.",
		PERSISTENT_LOW_MOOD:
			"Your mood has been low most days for two weeks. That's worth talking to someone about: your doctor, a vårdcentral, or 1177 for advice.",
		ENERGY_TREND_LOW:
			"Your energy has dipped this week, so the plan holds steady instead of stepping up.",
	},
	pattern: {
		title: "Your energy",
		body: "On days after you moved, your energy averaged {after}; on other days {other}.",
		caveat: "This shows a pattern, not proof of cause.",
	},
	reasons: {
		START_BASE: "A gentle start, built from what you do now.",
		RAMP: "A little more movement than last week.",
		HOLD: "Same as last week while things settle.",
		HOLD_ENERGY: "Holding steady: your energy has been lower lately.",
		RIGHT_SIZE: "Last week was busy, so the plan shrank to fit.",
		REENTRY: "A lighter week to get going again.",
		MAINTENANCE: "A light week: two short strength sessions and easy walks.",
		AEROBIC_VIA_EVERYDAY:
			"Walks and everyday movement count toward your minutes.",
		MOBILITY_IN_COOLDOWN: "Mobility fits in after a strength session.",
		RUN_PATH_AFTER_WALKING:
			"Walk–run starts once 30 minutes of brisk walking feels easy.",
		RUN_PATH_RUNS:
			"Walk–run sessions from your run plan take the place of some walks.",
		RUN_PATH_HELD:
			"Walk–run is paused for now; its sessions are walks of the same length.",
		DROP_MOBILITY: "Mobility dropped to make room this week.",
		SHORTEN_AEROBIC: "Walks shortened to fit the days left.",
		STRENGTH_TO_SHORT: "Strength switched to the 10-minute version to fit.",
		DROP_AEROBIC: "A walk dropped to fit the days left.",
		DROP_STRENGTH: "One strength session dropped; one is still a good week.",
		REST_AFTER_LEGS:
			"No strength the day after a heavy leg day: a walk, some mobility or rest.",
		NO_DAYS: "No training days left this week.",
		SCREEN_BLOCKED: "No plan until you've talked to a doctor.",
		MODE_LIGHT: "Light plan until you've had the go-ahead.",
		MODE_PREGNANCY: "Pregnancy defaults: moderate effort.",
		MODE_POSTPARTUM: "Early postpartum defaults: easy effort.",
	} as Record<string, string>,
	progress: {
		CALIBRATE: "First time: find a level where a few more reps would be easy.",
		CALIBRATE_DOWN: "One step easier to find your level.",
		CALIBRATE_UP: "A harder version to find your level.",
		ADD_REP: "One more rep than last time.",
		ADD_TIME: "Five seconds longer than last time.",
		REPEAT: "Same as last time.",
		ADD_LOAD: "A heavier weight.",
		NEXT_BAND: "The next band up.",
		NEXT_VARIATION: "A harder version: you've earned it.",
		REP_CAP_20: "Up to 20 reps before moving on.",
		SLOW_LOWERING: "Same reps, lowering slowly (3 seconds).",
		ADD_SET: "One more set.",
		TOP_OF_LADDER: "You're at the top of this one. Keep it up.",
		RUNG_TOO_HARD: "One step easier after last time.",
		CONSERVATIVE: "Kept easy: reps only, no harder versions for now.",
		REENTRY: "Easing back in after a break.",
		HOLD: "Holding steady this week.",
		SWAPPED: "The version you chose instead.",
		HARDER: "The harder version you asked for: find your level first.",
		FIND_WEIGHT:
			"The first time is for finding the weight. Machines differ, so change it freely.",
		MORE_REPS: "Same weight, a rep or two more.",
		LESS_LOAD: "A little lighter after last time.",
		EMPTY_BAR:
			"20 kg is the empty bar, no plates. Start there and see how it feels.",
		BAR_TOO_HEAVY:
			"The bar was too heavy last time, so here is the same lift with dumbbells. The weight is per hand.",
		EASY_ELSEWHERE:
			"A little more: this movement felt easy in your last workout.",
		HARD_ELSEWHERE:
			"Taking it a little easier: this movement felt hard in your last workout.",
	} as Record<string, string>,
	effort: {
		q: "How did it feel?",
		easy: "Easy",
		good: "Good",
		hard: "Hard",
		couldnt_finish: "Couldn't finish",
	},
	logger: {
		colSeconds: "Seconds",
		colBand: "Band",
		colReps: "Reps",
		colKg: "kg",
		reps: "{min}–{max} reps",
		seconds: "{n} s",
		hold: "Hold {n} s",
		eachSide: "each side",
		slow: "lower slowly (3 s)",
		pause: "pause at the bottom",
		inTank: "stop with {n} left in the tank",
		rounds: "{n|# round|# rounds}",
		bandOf: "Band for set {n}",
		nextIn: "Then: {name}",
		secondsOf: "Seconds for set {n}",
	},
	settings: {
		title: "Goal",
		current: "Current goal",
		editAnswers: "Edit my answers",
		switchToHealth: "Switch to Health & energy",
		switchToStrength: "Switch to Strength first",
		switchNote:
			"Your history stays. The plan on Today changes to match the goal.",
		assessed: "I've been assessed by a doctor",
		detailed: "Show training terms",
		startHint:
			"Your answers about how active you are and what you can do decide where each exercise starts. After that the plan follows what you log, and during a workout each exercise's menu has a harder version.",
	},
	harder: {
		button: "Harder version",
		hint: "One step up, from now on",
		title: "Harder version",
		loading: "Finding the next step…",
		confirm: "{to} instead of {from}, from now on.",
		firstTime:
			"The first time is for finding your level: stop while it still feels good, then tap how it felt. Too much? Swap back to the easier one from the exercise's menu.",
		use: "Use the harder version",
		keep: "Keep the current one",
		done: "{name} from now on.",
		ok: "OK",
	},
};
