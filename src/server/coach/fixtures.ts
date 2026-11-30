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

/** "2026-11-30" → "Mon 30 Nov" (with the year when it isn't this year). */
function niceDate(iso: string): string {
	const d = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return iso;
	const thisYear = d.getUTCFullYear() === new Date().getUTCFullYear();
	return d.toLocaleDateString("en-GB", {
		timeZone: "UTC",
		weekday: "short",
		day: "numeric",
		month: "short",
		...(thisYear ? {} : { year: "numeric" }),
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
