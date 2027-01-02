// The "Health & energy" goal profile (research 05): what onboarding asks, the constants the
// engine plans with, and the mode the answers put the plan in. Pure and shared by the server
// and the phone; every number here is either guideline-based (WHO 2020, FoHM, ACSM 2026) or
// marked as a design choice in the research.

export const GOALS = ["strength", "health"] as const;
export type Goal = (typeof GOALS)[number];

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const; // Monday = 0
export type Weekday = (typeof WEEKDAYS)[number];

export const AGE_BANDS = ["18-29", "30-49", "50-64", "65+"] as const;
export type AgeBand = (typeof AGE_BANDS)[number];

export const EQUIPMENT = [
	"bands",
	"dumbbells",
	"kettlebell",
	"pullup_bar",
	"step",
	"chair",
	"mat",
] as const;
export type EquipmentItem = (typeof EQUIPMENT)[number];

export const MODALITIES = [
	"walking",
	"running",
	"cycling",
	"swimming",
	"dancing",
	"hiking",
	"yoga",
	"team_sports",
] as const;
export type Modality = (typeof MODALITIES)[number];

/** Minutes per session, as answered (§5.2 q9); the value is the bucket's top. */
export const MINUTE_BUCKETS = [20, 30, 45, 60] as const;
export type MinuteBucket = (typeof MINUTE_BUCKETS)[number];

/** PAR-Q+-style general health questions (§5.3), in order. */
export const SCREEN_QUESTIONS = [
	"heart",
	"chest_pain",
	"dizziness",
	"chronic",
	"medication",
	"joint",
	"supervised",
] as const;
export type ScreenQuestion = (typeof SCREEN_QUESTIONS)[number];
/** A yes to these means "talk to a doctor first" and no plan until she confirms an assessment. */
export const URGENT_SCREEN: readonly ScreenQuestion[] = [
	"chest_pain",
	"dizziness",
];

export type ScreenAnswers = Record<ScreenQuestion, boolean | null>;

/** Any yes in the screen (an unanswered question is neither). */
export const screenYes = (
	a: Partial<ScreenAnswers> | null,
	qs: readonly ScreenQuestion[] = SCREEN_QUESTIONS,
) => a != null && qs.some((q) => a[q] === true);

/**
 * The screen as saved from the form: partial answers are kept (a yes still counts with others
 * blank); only a screen with nothing answered is stored as skipped. Follow-ups are kept for the
 * yes they belong to, and joint regions unless she answered no to the joint question.
 */
export function packScreen(
	answers: Partial<ScreenAnswers>,
	s: Pick<HealthProfile["screen"], "cleared" | "assessed" | "regions">,
): Pick<
	HealthProfile["screen"],
	"answers" | "cleared" | "assessed" | "regions"
> {
	const full = Object.fromEntries(
		SCREEN_QUESTIONS.map((q) => [q, answers[q] ?? null]),
	) as ScreenAnswers;
	const any = SCREEN_QUESTIONS.some((q) => full[q] != null);
	const otherYes = screenYes(
		full,
		SCREEN_QUESTIONS.filter((q) => !URGENT_SCREEN.includes(q)),
	);
	return {
		answers: any ? full : null,
		cleared: otherYes ? s.cleared : null,
		assessed: screenYes(full, URGENT_SCREEN) ? s.assessed : false,
		regions: full.joint === false ? [] : s.regions,
	};
}

export const JOINT_REGIONS = [
	"knee",
	"hip",
	"back",
	"shoulder",
	"elbow",
	"wrist",
	"ankle",
	"neck",
] as const;
export type JointRegion = (typeof JOINT_REGIONS)[number];

/**
 * "What can you do today?": the movements she can do with good form and a few reps to spare, by
 * the pattern they place (ladders.ts `testedRank`). A tick only ever starts a pattern higher up.
 */
export const CAN_DO = [
	"squat",
	"push",
	"hinge",
	"lunge",
	"core",
	"pull",
] as const;
export type CanDo = (typeof CAN_DO)[number];

/** What her strength sessions lead with: the whole body, or legs and glutes first. */
export const FOCUSES = ["whole", "glutes"] as const;
export type Focus = (typeof FOCUSES)[number];

/** The row in the start test is done with 10 kg: only asked when she has about that weight. */
export const canTestRow = (kg: readonly number[]) =>
	kg.some((k) => k >= 8 && k <= 12);

export type PregnancyStatus =
	"none" | "pregnant" | "postpartum" | "undisclosed";

export type HealthProfile = {
	ageBand: AgeBand | null;
	activity: {
		/** Days a week with at least moderate activity, past month (exercise vital sign). */
		days: number;
		/** Minutes on those days. */
		minutes: number;
		strengthDays: 0 | 1 | 2;
		walk30: "yes" | "unsure" | "no";
	};
	equipment: {
		items: EquipmentItem[];
		/** Bands, light → heavy. */
		bands: string[];
		/** Dumbbell weights she has, kg (fixed pairs or what an adjustable set makes). */
		dumbbellsKg: number[];
		kettlebellsKg: number[];
		gym: "never" | "occasionally" | "regularly";
	};
	days: Weekday[];
	minutes: MinuteBucket;
	gymDays: Weekday[];
	/** Ticks in the start test; missing on profiles from before it (as none ticked). */
	canDo?: CanDo[];
	/** Missing: the whole body. */
	focus?: Focus;
	/** "On busy days, would a 10-minute version help?" */
	tenMinute: boolean;
	prefs: {
		likes: Modality[];
		dislikes: Modality[];
		floorOk: boolean;
		jumpOk: boolean;
		outdoor: "outdoor" | "indoor" | "both";
	};
	/** Wants to work toward 5 km with walk–run (§3.3); only offered when allowed. */
	runPath: boolean;
	screen: {
		/**
		 * Yes/no per SCREEN_QUESTIONS, null where she left one unanswered; null as a whole when
		 * she skipped the screen. A yes counts whether or not the rest are answered.
		 */
		answers: ScreenAnswers | null;
		/** 3b: a professional said exercise is okay. */
		cleared: "yes" | "no" | "unsure" | null;
		/** After an urgent yes: she confirms she has been assessed. */
		assessed: boolean;
		/** Joint or bone problem regions (amber for their patterns until cleared). */
		regions: JointRegion[];
		at: number;
	};
	pregnancy: {
		status: PregnancyStatus;
		/** Date of birth of the baby (postpartum) or of the answer, YYYY-MM-DD. */
		since: string | null;
		due: string | null;
	};
	checkinMode: "daily" | "before" | "off";
	/** Implementation intentions (§4.2): when and where for sessions A and B. */
	cues: {
		label: "A" | "B";
		day: Weekday | null;
		time: string;
		place: string;
	}[];
	/** Plain words by default; "detailed" lets the coach use training terms. */
	detailed: boolean;
	/** Her time zone (IANA), for "today" and the Monday week start. */
	tz: string;
	onboardedAt: number;
};

export const HEALTH = {
	aerobicTarget: 150,
	aerobicStretch: 300,
	vigorousWeight: 2,
	rampMin: 10,
	rampMax: 15,
	strengthN: 2,
	strengthNMax: 3,
	strengthMinSessionMin: 10,
	repRange: [8, 15] as const,
	repCap: 20,
	holdRange: [20, 45] as const,
	holdStep: 5,
	carryS: [30, 60] as const,
	setsStart: { inactive: 1, some: 2, active: 2 } as const,
	/** Starting sets for a movement ticked in the start test. */
	setsTested: 2,
	setsMax: 3,
	restS: [45, 90] as const,
	mobilityN: 2,
	mobilityMin: 8,
	/** Starting aerobic base by activity tier (§6.2, design choice). */
	startBase: { inactive: 60, some: 90, active: 150 } as const,
	/** Re-entry after this many days off (§6.3). */
	reentryDays: 14,
	/** "Welcome back" and the short version after this many days off (§4.2). */
	welcomeBackDays: 7,
} as const;

/** Four effort chips per exercise (§6.1), mapped to reps in reserve for the shared engine. */
export const EFFORTS = ["easy", "good", "hard", "couldnt_finish"] as const;
export type Effort = (typeof EFFORTS)[number];
export const EFFORT_TO_RIR: Record<Effort, number> = {
	easy: 4,
	good: 2.5,
	hard: 1,
	couldnt_finish: 0,
};
/** Reps left on a set, as the same words: 4+ easy, 2–3 good, fewer hard. */
export const effortOf = (rir: number): Effort =>
	rir >= 3.5 ? "easy" : rir >= 1.5 ? "good" : "hard";

export type ActivityTier = "inactive" | "some" | "active";

export function activityTier(p: Pick<HealthProfile, "activity">): ActivityTier {
	const weekly = p.activity.days * p.activity.minutes;
	return weekly < 60 ? "inactive" : weekly < 150 ? "some" : "active";
}

/**
 * normal | light (a yes in the screen without clearance) | pregnancy | postpartum (< 12 weeks)
 * | blocked (chest pain or fainting, not yet assessed: no plan at all).
 */
export type HealthMode =
	"normal" | "light" | "pregnancy" | "postpartum" | "blocked";

const WEEK = 7 * 86_400_000;

export function weeksSince(date: string | null, now: number): number | null {
	if (!date) return null;
	const t = Date.parse(`${date}T12:00:00Z`);
	return Number.isFinite(t) ? (now - t) / WEEK : null;
}

export function healthMode(
	p: Pick<HealthProfile, "screen" | "pregnancy">,
	now: number,
): HealthMode {
	const a = p.screen.answers;
	if (screenYes(a, URGENT_SCREEN) && !p.screen.assessed) return "blocked";
	if (screenYes(a) && p.screen.cleared !== "yes") return "light";
	// While she says she is pregnant the pregnancy plan holds, whatever the date: past the due
	// date the birth reminder asks for the birth date, and early postpartum counts from that.
	if (p.pregnancy.status === "pregnant") return "pregnancy";
	if (p.pregnancy.status === "postpartum") {
		const w = weeksSince(p.pregnancy.since, now);
		if (w == null || w < 12) return "postpartum";
	}
	return "normal";
}

/** Light, pregnancy and early postpartum: reps only, no rung advances, easy effort. */
export const conservativeMode = (m: HealthMode) =>
	m === "light" || m === "pregnancy" || m === "postpartum";

export const isPregnant = (p: Pick<HealthProfile, "pregnancy">) =>
	p.pregnancy.status === "pregnant";

/**
 * The cautious modes that apply, for notes and reasons. Light mode outranks pregnancy and early
 * postpartum in `healthMode`, but their protections and notes still apply alongside it.
 */
export function modeNotes(
	p: Pick<HealthProfile, "screen" | "pregnancy">,
	now: number,
): ("light" | "pregnancy" | "postpartum")[] {
	const mode = healthMode(p, now);
	if (mode === "blocked") return [];
	const under = healthMode(
		{ ...p, screen: { ...p.screen, answers: null } },
		now,
	);
	return [...new Set([mode, under])].filter(
		(m): m is "light" | "pregnancy" | "postpartum" => conservativeMode(m),
	);
}

/** The walk-to-run 5K offer (§3.3, §5.2 q10b) is only shown when this holds. */
export function runPathAllowed(
	p: Pick<HealthProfile, "prefs" | "screen" | "pregnancy" | "activity">,
	now: number,
): boolean {
	return (
		!p.prefs.dislikes.includes("running") &&
		healthMode(p, now) === "normal" &&
		!screenYes(p.screen.answers) &&
		p.activity.walk30 !== "no"
	);
}

export function balanceTarget(p: Pick<HealthProfile, "ageBand">): number {
	return p.ageBand === "65+" ? 3 : 0;
}

/** Which ladder column a day uses (§2.3): gym days use the gym, home days her home kit. */
export type EquipLevel = "none" | "bands" | "db" | "gym";

export function homeLevel(p: Pick<HealthProfile, "equipment">): EquipLevel {
	const i = p.equipment.items;
	if (i.includes("dumbbells") || i.includes("kettlebell")) return "db";
	if (i.includes("bands")) return "bands";
	return "none";
}

export function levelForDay(
	p: Pick<HealthProfile, "equipment" | "gymDays">,
	day: Weekday,
): EquipLevel {
	if (p.equipment.gym !== "never" && p.gymDays.includes(day)) return "gym";
	return homeLevel(p);
}

/** A profile for new accounts and for tests; onboarding fills in the rest. */
export function defaultHealthProfile(now: number): HealthProfile {
	return {
		ageBand: null,
		activity: { days: 2, minutes: 30, strengthDays: 0, walk30: "yes" },
		equipment: {
			items: [],
			bands: [],
			dumbbellsKg: [],
			kettlebellsKg: [],
			gym: "never",
		},
		days: [0, 2, 4],
		minutes: 30,
		gymDays: [],
		tenMinute: true,
		prefs: {
			likes: ["walking"],
			dislikes: [],
			floorOk: true,
			jumpOk: false,
			outdoor: "both",
		},
		runPath: false,
		screen: {
			answers: null,
			cleared: null,
			assessed: false,
			regions: [],
			at: now,
		},
		pregnancy: { status: "none", since: null, due: null },
		checkinMode: "daily",
		cues: [],
		detailed: false,
		tz: "UTC",
		onboardedAt: now,
	};
}
