// A scripted stand-in for the model (development only: COACH_FIXTURES=1, never in production).
// It picks tools by keywords and answers from their results, so the coach screens can be
// demonstrated and screenshotted without a key. Tests use their own stubs.
import type { ChatFn, ChatMessage, ChatResponse } from "./client.ts";

let n = 0;
const call = (
	name: string,
	args: Record<string, unknown> = {},
): ChatResponse => ({
	message: {
		content: null,
		tool_calls: [
			{
				id: `fx_${++n}`,
				type: "function",
				function: { name, arguments: JSON.stringify(args) },
			},
		],
	},
	usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 },
});
const say = (content: string): ChatResponse => ({
	message: { content },
	usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 },
});

const text = (m: ChatMessage | undefined) =>
	typeof m?.content === "string"
		? m.content
		: (m?.content ?? []).map((p) => ("text" in p ? p.text : "")).join("");

type Lift = {
	exercise: string;
	exerciseId: string;
	currentE1rmKg: number | null;
	trendPctPerWeek: number;
	plateau: boolean;
	projectedE1rmIn4WeeksKg: number | null;
	nextPrescription: string | null;
};

type RunPlan = {
	plan?: null;
	goal?: string;
	phase?: string;
	walkRunStep?: {
		step: number;
		of: number;
		runMin: number;
		walkMin: number;
		reps: number;
	} | null;
	weeklyMinutesTarget?: number;
	thisWeek?: {
		type: string;
		date: string | null;
		minutes: number;
		status: string;
		why: string[];
	}[];
	painGate?: {
		state: string | null;
		restUntil: string | null;
		seePhysio: boolean;
	};
	timeline?: { earliestGoalDate: string } | null;
};

const RUN_LABEL: Record<string, string> = {
	walk_run: "walk-run",
	easy: "easy run",
	strides: "easy run with strides",
	quality: "quality run",
	long: "long run",
};

const GOAL_LABEL: Record<string, string> = {
	run30: "30-minute run",
	"5k": "5K",
	"10k": "10K",
	half: "half marathon",
	marathon: "marathon",
};

/** "2026-11-30" → "Mon 30 Nov"; another year → "1 Feb 2027". */
function niceDate(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return iso;
	const thisYear = d.getUTCFullYear() === new Date().getUTCFullYear();
	return d.toLocaleDateString("en-GB", {
		timeZone: "UTC",
		...(thisYear ? { weekday: "short" } : { year: "numeric" }),
		day: "numeric",
		month: "short",
	});
}

function runAnswer(p: RunPlan): string {
	if (!p.goal)
		return "You haven't set a running goal yet. Pick one on the Run tab and I'll talk you through the plan.";
	const lines: string[] = [];
	if (p.painGate?.state === "red")
		lines.push(
			`Running is paused until ${p.painGate.restUntil ? niceDate(p.painGate.restUntil) : "the pain settles"} after a red pain check. That's the plan working, not a setback.`,
		);
	else if (p.painGate?.state === "amber")
		lines.push(
			"Your last check was amber, so the plan holds and the next run is at least 30 % shorter, easy and flat.",
		);
	if (p.walkRunStep)
		lines.push(
			`You're on walk-run step ${p.walkRunStep.step} of ${p.walkRunStep.of}: ${p.walkRunStep.reps} × ${p.walkRunStep.runMin} min running with ${p.walkRunStep.walkMin} min walking. Two green sessions move you up a step.`,
		);
	else
		lines.push(
			`This week is ${p.weeklyMinutesTarget} minutes of running, almost all easy.`,
		);
	const next = p.thisWeek?.find((r) => r.status === "planned");
	if (next)
		lines.push(
			`Next: ${RUN_LABEL[next.type] ?? next.type}, ${next.minutes} min${next.date ? ` on ${niceDate(next.date)}` : ""}${next.why.length ? ` (${next.why.join(" ").toLowerCase()})` : ""}.`,
		);
	if (p.timeline)
		lines.push(
			`If checks stay green, the ${GOAL_LABEL[p.goal] ?? p.goal} goal is realistic from about ${niceDate(p.timeline.earliestGoalDate)}.`,
		);
	if (p.painGate?.seePhysio)
		lines.push(
			"Two red checks in four weeks: that pattern is worth a physiotherapist's look.",
		);
	return lines.join("\n\n");
}

type Week = {
	targets: { movementMinutes: number; strengthSessions: number };
	done: { movementMinutes: number; strengthSessions: number };
	nextUp: string | null;
	queue: {
		id: string;
		kind: string;
		what: string;
		minutes: number;
		day: string;
		status: string;
	}[];
};

const WHAT_SV: Record<string, string> = {
	brisk_walk: "en rask promenad",
	cycling: "en cykeltur",
	swimming: "simning",
	dancing: "dans",
	hiking: "en vandring",
	mobility: "rörlighet",
};
const WHAT_EN: Record<string, string> = {
	brisk_walk: "a brisk walk",
	cycling: "a bike ride",
	mobility: "mobility",
};
const DAY_SV: Record<string, string> = {
	Mon: "måndag",
	Tue: "tisdag",
	Wed: "onsdag",
	Thu: "torsdag",
	Fri: "fredag",
	Sat: "lördag",
	Sun: "söndag",
};

/** The Health & energy coach: plain, warm, from get_week / get_checkins. */
function healthAnswer(
	sv: boolean,
	q: string,
	names: string[],
	last: Record<string, unknown>,
): ChatResponse {
	if (names.length === 0) {
		if (/trött|energi|orkar|tired|energy|sleep|sömn/.test(q))
			return call("get_checkins", { days: 7 });
		return call("get_week");
	}
	const lastName = names.at(-1);
	if (lastName === "get_checkins") {
		const c = last as {
			averages: { energy: number | null; sleep: number | null };
			lowEnergyDaysLast14: number;
		};
		const e = c.averages.energy;
		const first =
			e == null
				? sv
					? "Tack för att du säger till. Gör gärna dagens incheckning, så kan planen ta hänsyn till hur du mår."
					: "Thanks for telling me. Do today's check-in and the plan can take how you feel into account."
				: sv
					? `Din energi har legat på ungefär ${String(e).replace(".", ",")} av 5 den senaste veckan.`
					: `Your energy has been around ${e} out of 5 this past week.`;
		return say(
			sv
				? `${first} Låga dagar är helt okej: då kan du välja 10-minutersversionen, en lugn promenad eller vila, det som känns rätt.\n\nEn kort promenad i dagsljus brukar vara ett bra val för både energi och sömn.`
				: `${first} Low days are fine: pick the 10-minute version, an easy walk or rest, whatever feels right.\n\nA short walk in daylight is often a good choice for both energy and sleep.`,
		);
	}
	if (lastName === "propose_short_version")
		return say(
			sv
				? "Jag har gjort ett utkast: nästa styrkepass blir 10-minutersversionen, fyra övningar två varv. Titta på det nedan och genomför det om det passar."
				: "I've drafted it: the next strength session becomes the 10-minute version, four exercises, two rounds. Have a look below and apply it if it suits you.",
		);
	const w = last as Week;
	const next = w.queue.find((i) => i.id === w.nextUp);
	if (
		/10 min|kort|short|ont om tid|busy/.test(q) &&
		next?.kind === "strength" &&
		!names.includes("propose_short_version")
	)
		return call("propose_short_version", {
			itemId: next.id,
			rationale: sv
				? "En kort runda räknas också och håller igång vanan."
				: "A short round still counts and keeps the habit going.",
		});
	const what = (i: Week["queue"][number]) =>
		i.kind === "strength"
			? sv
				? `styrkepass ${i.what.replace("strength ", "")}`
				: `strength ${i.what.replace("strength ", "")}`
			: ((sv ? WHAT_SV : WHAT_EN)[i.what] ?? i.what.replace("_", " "));
	const s = w.done.strengthSessions;
	const lines = sv
		? [
				s > 0
					? `Snyggt, ${s} av ${w.targets.strengthSessions} styrkepass är redan gjorda den här veckan, och ${w.done.movementMinutes} av ${w.targets.movementMinutes} rörelseminuter.`
					: `Den här veckan siktar planen på ${w.targets.strengthSessions} korta styrkepass och ${w.targets.movementMinutes} rörelseminuter. Allt räknas, även korta promenader.`,
				next
					? `Härnäst: ${what(next)}, cirka ${next.minutes} minuter (förslagsvis ${DAY_SV[next.day] ?? next.day}).`
					: "Allt i veckans lista är gjort. Vila gärna, eller ta en lugn promenad om du har lust.",
				"Har du en trött dag kan du köra 10-minutersversionen i stället. Säg till om du vill flytta något.",
			]
		: [
				s > 0
					? `Nice, ${s} of ${w.targets.strengthSessions} strength sessions done this week, and ${w.done.movementMinutes} of ${w.targets.movementMinutes} movement minutes.`
					: `This week the plan aims for ${w.targets.strengthSessions} short strength sessions and ${w.targets.movementMinutes} movement minutes. It all counts, short walks too.`,
				next
					? `Next up: ${what(next)}, about ${next.minutes} minutes (${next.day} suggested).`
					: "Everything on this week's list is done. Rest, or take an easy walk if you feel like it.",
				"On a tired day, the 10-minute version works too. Tell me if you'd like to move something.",
			];
	return say(lines.join("\n\n"));
}

export const fixtureChat: ChatFn = async (req) => {
	if (req.json) {
		const facts = JSON.parse(
			text(req.messages.at(-1)).replace(/^[^{]*/, ""),
		) as { improved: string[]; stalled: string[]; focus: string[] };
		return say(
			JSON.stringify({
				summary:
					"Here is your week so far, straight from the engine's numbers.",
				improved: facts.improved,
				stalled: facts.stalled,
				focus: facts.focus,
			}),
		);
	}
	const lastUser = req.messages
		.map((m, i) => ({ m, i }))
		.filter(({ m }) => m.role === "user")
		.at(-1);
	const q = text(lastUser?.m).toLowerCase();
	const after = req.messages.slice((lastUser?.i ?? 0) + 1);
	const tools = after
		.filter((m) => m.role === "tool")
		.map((m) => ({
			id: (m as { tool_call_id: string }).tool_call_id,
			body: JSON.parse(text(m)) as Record<string, unknown>,
		}));
	const names = after.flatMap((m) =>
		m.role === "assistant"
			? (m.tool_calls ?? []).map((c) => c.function.name)
			: [],
	);

	const health = (req.tools ?? []).some((t) => t.function.name === "get_week");
	if (health || names.includes("get_week") || names.includes("get_checkins")) {
		const sv = /reply in Swedish/.test(text(req.messages[0]));
		return healthAnswer(sv, q, names, tools.at(-1)?.body ?? {});
	}
	if (names.length === 0) {
		if (/\b(run|runs|running|jog|knee|5k|10k|marathon)\b/.test(q))
			return call("get_run_plan");
		if (/plateau|stuck|stall/.test(q)) return call("get_lift_trends");
		if (/volume|sets|enough/.test(q)) return call("get_weekly_volume");
		if (/plan|next week|this week/.test(q)) return call("get_plan");
		return call("get_lift_trends");
	}
	const last = tools.at(-1)?.body ?? {};
	const lastName = names.at(-1);
	if (lastName === "get_lift_trends") {
		const lifts = (last.lifts ?? []) as Lift[];
		// Prefer the lift the question names ("bench", "squat"), then any plateau.
		const words = q.split(/\W+/).filter((w) => w.length > 3);
		const named = (l: Lift) =>
			words.some((w) => l.exercise.toLowerCase().includes(w));
		const stuck =
			lifts.find((l) => l.plateau && named(l)) ??
			lifts.find((l) => l.plateau) ??
			lifts.find((l) => l.trendPctPerWeek <= 0.25);
		if (
			/plateau|stuck|stall/.test(q) &&
			stuck &&
			!names.includes("propose_exercise_change")
		)
			return call("propose_exercise_change", {
				exerciseId: stuck.exerciseId,
				changes: { repMin: 6, repMax: 10 },
				rationale: `${stuck.exercise} has been flat; a new rep range is a fresh stimulus without adding fatigue.`,
			});
		const lines = lifts
			.slice(0, 4)
			.map(
				(l) =>
					`- ${l.exercise}: e1RM ${l.currentE1rmKg ?? "–"} kg, ${l.trendPctPerWeek >= 0 ? "+" : ""}${l.trendPctPerWeek} %/week${l.projectedE1rmIn4WeeksKg ? `, about ${l.projectedE1rmIn4WeeksKg} kg in 4 weeks if it holds` : ""}.`,
			);
		return say(`Here's where your main lifts stand:\n${lines.join("\n")}`);
	}
	if (lastName?.startsWith("propose_")) {
		const d = last as { status?: string; violations?: string[] };
		const proposal = after
			.flatMap((m) => (m.role === "assistant" ? (m.tool_calls ?? []) : []))
			.find((c) => c.function.name.startsWith("propose_"));
		const target = (
			JSON.parse(proposal?.function.arguments ?? "{}") as {
				exerciseId?: string;
			}
		).exerciseId;
		const ex = (
			tools.find((t) => Array.isArray(t.body.lifts))?.body.lifts as
				| Lift[]
				| undefined
		)?.find((l) => l.exerciseId === target);
		return say(
			d.status === "pending"
				? `${ex ? `${ex.exercise} has been flat at about ${ex.currentE1rmKg} kg. ` : ""}I've drafted a change to 6–10 reps for the rest of the block. Review it below and apply it if it suits you; deload weeks stay as planned.`
				: `The engine blocked that draft: ${(d.violations ?? []).join(" ")}`,
		);
	}
	if (lastName === "get_run_plan") return say(runAnswer(last as RunPlan));
	if (lastName === "get_weekly_volume") {
		const groups = (last.groups ?? []) as {
			group: string;
			hardSets: number;
			target: number | null;
		}[];
		return say(
			`This week so far:\n${groups.map((g) => `- ${g.group}: ${g.hardSets}${g.target ? ` of ${g.target}` : ""} sets`).join("\n")}`,
		);
	}
	return say(
		"Your plan is up to date. Ask me about a lift, your volume, or a change you have in mind.",
	);
};
