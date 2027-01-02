// Goal choice and the Health & energy onboarding (research 05 §5): every health question is
// optional, the answers drive the plan's defaults, and all of it can be edited later.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ChevronLeft } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	Button,
	Card,
	Chip,
	inputClass,
	PageHeader,
	Segmented,
} from "#/components/ui.tsx";
import {
	AGE_BANDS,
	CAN_DO,
	canTestRow,
	defaultHealthProfile,
	EQUIPMENT,
	FOCUSES,
	type Goal,
	type HealthProfile,
	isPregnant,
	JOINT_REGIONS,
	MINUTE_BUCKETS,
	MODALITIES,
	packScreen,
	runPathAllowed,
	SCREEN_QUESTIONS,
	type ScreenAnswers,
	type ScreenQuestion,
	URGENT_SCREEN,
	WEEKDAYS,
	type Weekday,
} from "#/engine/health/profile.ts";
import { format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import { refresh, useApp } from "#/lib/app-store.ts";
import { cn } from "#/lib/utils.ts";

export const Route = createFileRoute("/onboarding")({
	validateSearch: (s: Record<string, unknown>): { step?: number } => {
		const n = Number(s.step);
		return Number.isInteger(n) && n > 0 ? { step: n } : {};
	},
	component: Onboarding,
});

const STEPS = [
	"goal",
	"screen",
	"pregnancy",
	"about",
	"equipment",
	"start",
	"schedule",
	"prefs",
	"habits",
	"privacy",
] as const;

const PRESET_BANDS = ["light", "medium", "heavy", "xheavy"] as const;

type Answers = Partial<ScreenAnswers>;

const toggle = <T,>(xs: readonly T[], x: T): T[] =>
	xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x];

const kgList = (s: string) =>
	[
		...new Set(
			s
				.split(/[,;\s]+/)
				.map((x) => Number(x.replace(",", ".")))
				.filter((x) => Number.isFinite(x) && x >= 0.5 && x <= 100),
		),
	].sort((a, b) => a - b);

function Onboarding() {
	// The form starts from her saved answers, so wait for the local copy to load.
	const ready = useApp((s) => s.ready);
	return ready ? <OnboardingForm /> : null;
}

function OnboardingForm() {
	const t = useT();
	const o = t.health.onboarding;
	const navigate = useNavigate();
	const search = Route.useSearch();
	const boot = useApp((s) => s.boot);
	const existing = boot?.health?.profile ?? null;
	const [now] = useState(() => Date.now());
	const [goal, setGoal] = useState<Goal>(
		existing || boot?.goal === "health" ? "health" : "strength",
	);
	const [p, setP] = useState<HealthProfile>(
		() => existing ?? defaultHealthProfile(now),
	);
	const [answers, setAnswers] = useState<Answers>(
		() => existing?.screen.answers ?? {},
	);
	const [dumbbells, setDumbbells] = useState(() =>
		(existing?.equipment.dumbbellsKg ?? []).join(", "),
	);
	const [kettlebells, setKettlebells] = useState(() =>
		(existing?.equipment.kettlebellsKg ?? []).join(", "),
	);
	const [step, setStep] = useState(
		Math.min((search.step ?? 1) - 1, STEPS.length - 1),
	);
	const [saving, setSaving] = useState(false);
	// Steps she has seen on this visit: a reviewed screen or pregnancy answer resets its
	// reminder clock on the server.
	const [seen] = useState(() => new Set<string>());
	const [error, setError] = useState(false);

	const patch = (x: Partial<HealthProfile>) =>
		setP((cur) => ({ ...cur, ...x }));
	const answered = SCREEN_QUESTIONS.every((q) => answers[q] != null);
	const yes = (q: ScreenQuestion) => answers[q] === true;
	const urgent = URGENT_SCREEN.some(yes);
	const otherYes = SCREEN_QUESTIONS.some(
		(q) => yes(q) && !URGENT_SCREEN.includes(q),
	);
	const screenNow = packScreen(answers, p.screen);
	// The 5K offer (§3.3) for a new opt-in; one she already made stays (held while her mode
	// pauses running) and can be turned off here, unless she now dislikes running.
	const runPathOffered =
		!p.prefs.dislikes.includes("running") &&
		(runPathAllowed({ ...p, screen: { ...p.screen, ...screenNow } }, now) ||
			existing?.runPath === true);

	type ProfileInput = Omit<HealthProfile, "onboardedAt" | "screen"> & {
		screen: Omit<HealthProfile["screen"], "at">;
	};
	const dumbbellsKg = p.equipment.items.includes("dumbbells")
		? kgList(dumbbells)
		: [];
	const kettlebellsKg = p.equipment.items.includes("kettlebell")
		? kgList(kettlebells).filter((k) => k >= 1)
		: [];
	const tests = CAN_DO.filter(
		(c) => c !== "pull" || canTestRow([...dumbbellsKg, ...kettlebellsKg]),
	);
	function profile(): ProfileInput {
		const { onboardedAt: _o, ...rest } = p;
		const { at: _a, ...screen } = p.screen;
		const items = p.equipment.items;
		return {
			...rest,
			equipment: {
				...p.equipment,
				bands: items.includes("bands") ? p.equipment.bands : [],
				dumbbellsKg,
				kettlebellsKg,
			},
			canDo: tests.filter((c) => p.canDo?.includes(c)),
			focus: p.focus ?? "whole",
			gymDays:
				p.equipment.gym === "never"
					? []
					: p.gymDays.filter((d) => p.days.includes(d)),
			runPath: p.runPath && runPathOffered,
			prefs: {
				...p.prefs,
				jumpOk: p.prefs.jumpOk && !isPregnant(p),
			},
			screen: { ...screen, ...screenNow },
			cues: p.cues.filter((c) => c.day != null || c.place || c.time),
			tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
		};
	}

	async function finish() {
		setSaving(true);
		setError(false);
		try {
			await api("/api/goal", {
				method: "PUT",
				body:
					goal === "health"
						? {
								goal,
								health: profile(),
								reviewed: (["screen", "pregnancy"] as const).filter((k) =>
									seen.has(k),
								),
							}
						: { goal },
			});
			await refresh();
			await navigate({
				to: goal === "strength" && !boot?.programme ? "/programme/new" : "/",
			});
		} catch {
			setError(true);
		} finally {
			setSaving(false);
		}
	}

	const last = goal === "strength" ? 0 : STEPS.length - 1;
	const kind = STEPS[step];
	seen.add(kind);
	const days = WEEKDAYS.map((d) => ({ d, label: t.health.weekday[d] }));
	const cue = (label: "A" | "B") =>
		p.cues.find((c) => c.label === label) ?? {
			label,
			day: null,
			time: "",
			place: "",
		};
	const setCue = (
		label: "A" | "B",
		x: Partial<HealthProfile["cues"][number]>,
	) =>
		patch({
			cues: [
				...p.cues.filter((c) => c.label !== label),
				{ ...cue(label), ...x },
			].sort((a, b) => a.label.localeCompare(b.label)),
		});

	let body: ReactNode;
	switch (kind) {
		case "goal":
			body = (
				<Section title={t.health.goal.title} intro={t.health.goal.intro}>
					{(["health", "strength"] as const).map((g) => (
						// biome-ignore lint/a11y/useSemanticElements: a large card acting as a radio
						<button
							key={g}
							type="button"
							role="radio"
							aria-checked={goal === g}
							onClick={() => setGoal(g)}
							className={cn(
								"w-full rounded-2xl border bg-card p-4 text-left",
								goal === g && "border-primary ring-2 ring-primary",
							)}
						>
							<span className="block font-bold text-lg">
								{t.health.goal[g]}
							</span>
							<span className="mt-1 block text-muted-foreground text-sm">
								{g === "health"
									? t.health.goal.healthBody
									: t.health.goal.strengthBody}
							</span>
						</button>
					))}
				</Section>
			);
			break;
		case "screen":
			body = (
				<Section title={o.screen.title} intro={o.screen.intro}>
					<ol className="space-y-4">
						{SCREEN_QUESTIONS.map((q, i) => (
							<li key={q}>
								<p className="mb-2 text-sm">
									<span className="mr-1 font-semibold">{i + 1}.</span>
									{o.screen.q[q]}
								</p>
								<YesNo
									label={o.screen.q[q]}
									value={answers[q] ?? null}
									onChange={(v) => setAnswers((a) => ({ ...a, [q]: v }))}
								/>
							</li>
						))}
					</ol>
					{urgent && (
						<Card className="border-destructive">
							<p className="flex items-center gap-2 font-bold">
								<AlertTriangle
									className="size-5 text-destructive"
									aria-hidden
								/>
								{o.screen.urgentTitle}
							</p>
							<p className="mt-1 text-sm">{o.screen.urgentBody}</p>
							<label className="mt-3 flex min-h-12 items-center gap-3 text-sm">
								<input
									type="checkbox"
									className="size-5 accent-primary"
									checked={p.screen.assessed}
									onChange={(e) =>
										patch({
											screen: { ...p.screen, assessed: e.target.checked },
										})
									}
								/>
								{o.screen.assessed}
							</label>
							{!p.screen.assessed && (
								<p className="text-muted-foreground text-xs">
									{o.screen.blockedNote}
								</p>
							)}
						</Card>
					)}
					{otherYes && (
						<div>
							<p className="mb-2 font-medium text-sm">{o.screen.clearedQ}</p>
							<Segmented
								label={o.screen.clearedQ}
								value={p.screen.cleared ?? "unsure"}
								onChange={(cleared) =>
									patch({ screen: { ...p.screen, cleared } })
								}
								options={(["yes", "no", "unsure"] as const).map((v) => ({
									value: v,
									label: o.screen.cleared[v],
								}))}
							/>
							<p className="mt-2 text-muted-foreground text-sm">
								{p.screen.cleared === "yes"
									? o.screen.clearedNote
									: o.screen.lightNote}
							</p>
						</div>
					)}
					{yes("joint") && (
						<div>
							<p className="mb-2 font-medium text-sm">{o.screen.regionsQ}</p>
							<ChipRow>
								{JOINT_REGIONS.map((r) => (
									<Chip
										key={r}
										active={p.screen.regions.includes(r)}
										onClick={() =>
											patch({
												screen: {
													...p.screen,
													regions: toggle(p.screen.regions, r),
												},
											})
										}
									>
										{o.regions[r]}
									</Chip>
								))}
							</ChipRow>
							<p className="mt-2 text-muted-foreground text-xs">
								{o.screen.regionsHint}
							</p>
						</div>
					)}
					<p className="text-muted-foreground text-xs">
						{o.screen.attribution}
					</p>
				</Section>
			);
			break;
		case "pregnancy":
			body = (
				<Section title={o.pregnancy.title} intro={o.optional}>
					<p className="text-sm">{o.pregnancy.q}</p>
					<div className="grid grid-cols-2 gap-2">
						{(["none", "pregnant", "postpartum", "undisclosed"] as const).map(
							(s) => (
								<Chip
									key={s}
									active={p.pregnancy.status === s}
									onClick={() =>
										patch({
											pregnancy: {
												status: s,
												since: s === "postpartum" ? p.pregnancy.since : null,
												due: s === "pregnant" ? p.pregnancy.due : null,
											},
										})
									}
								>
									{o.pregnancy[s]}
								</Chip>
							),
						)}
					</div>
					{p.pregnancy.status === "pregnant" && (
						<>
							<DateField
								label={o.pregnancy.due}
								value={p.pregnancy.due}
								onChange={(due) =>
									patch({ pregnancy: { ...p.pregnancy, due } })
								}
							/>
							<Note>{o.pregnancy.pregnantNote}</Note>
						</>
					)}
					{p.pregnancy.status === "postpartum" && (
						<>
							<DateField
								label={o.pregnancy.since}
								value={p.pregnancy.since}
								onChange={(since) =>
									patch({ pregnancy: { ...p.pregnancy, since } })
								}
							/>
							<Note>{o.pregnancy.postpartumNote}</Note>
						</>
					)}
				</Section>
			);
			break;
		case "about":
			body = (
				<Section title={o.activity.title}>
					<Question label={o.age.q}>
						<ChipRow>
							{AGE_BANDS.map((a) => (
								<Chip
									key={a}
									active={p.ageBand === a}
									onClick={() => patch({ ageBand: a })}
								>
									{a}
								</Chip>
							))}
							<Chip
								active={p.ageBand == null}
								onClick={() => patch({ ageBand: null })}
							>
								{o.age.skip}
							</Chip>
						</ChipRow>
					</Question>
					<Question label={o.activity.daysQ}>
						<ChipRow>
							{[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
								<Chip
									key={n}
									className="min-w-11"
									active={p.activity.days === n}
									onClick={() =>
										patch({ activity: { ...p.activity, days: n } })
									}
								>
									{n}
								</Chip>
							))}
						</ChipRow>
					</Question>
					{p.activity.days > 0 && (
						<Question label={o.activity.minutesQ}>
							<ChipRow>
								{[10, 20, 30, 45, 60, 90].map((n) => (
									<Chip
										key={n}
										active={p.activity.minutes === n}
										onClick={() =>
											patch({ activity: { ...p.activity, minutes: n } })
										}
									>
										{format(t.health.today.minutes, { n })}
									</Chip>
								))}
							</ChipRow>
						</Question>
					)}
					<Question label={o.activity.strengthQ}>
						<Segmented
							label={o.activity.strengthQ}
							value={p.activity.strengthDays}
							onChange={(strengthDays) =>
								patch({ activity: { ...p.activity, strengthDays } })
							}
							options={([0, 1, 2] as const).map((v) => ({
								value: v,
								label: o.activity.strength[v],
							}))}
						/>
					</Question>
					<Question label={o.activity.walkQ}>
						<Segmented
							label={o.activity.walkQ}
							value={p.activity.walk30}
							onChange={(walk30) =>
								patch({ activity: { ...p.activity, walk30 } })
							}
							options={(["yes", "unsure", "no"] as const).map((v) => ({
								value: v,
								label: o.activity.walk[v],
							}))}
						/>
					</Question>
				</Section>
			);
			break;
		case "equipment":
			body = (
				<Section title={o.equipment.title}>
					<Question label={o.equipment.q}>
						<ChipRow>
							{EQUIPMENT.map((e) => (
								<Chip
									key={e}
									active={p.equipment.items.includes(e)}
									onClick={() =>
										patch({
											equipment: {
												...p.equipment,
												items: toggle(p.equipment.items, e),
											},
										})
									}
								>
									{o.equipment.items[e]}
								</Chip>
							))}
						</ChipRow>
					</Question>
					{p.equipment.items.includes("bands") && (
						<Question label={o.equipment.bandsQ}>
							<ChipRow>
								{PRESET_BANDS.map((b) => (
									<Chip
										key={b}
										active={p.equipment.bands.includes(b)}
										onClick={() =>
											patch({
												equipment: {
													...p.equipment,
													bands: PRESET_BANDS.filter((x) =>
														x === b
															? !p.equipment.bands.includes(b)
															: p.equipment.bands.includes(x),
													),
												},
											})
										}
									>
										{o.bands[b]}
									</Chip>
								))}
							</ChipRow>
						</Question>
					)}
					{p.equipment.items.includes("dumbbells") && (
						<Question
							label={o.equipment.dumbbellsQ}
							hint={o.equipment.dumbbellsHint}
						>
							<input
								className={inputClass}
								inputMode="decimal"
								aria-label={o.equipment.dumbbellsQ}
								value={dumbbells}
								onChange={(e) => setDumbbells(e.target.value)}
							/>
						</Question>
					)}
					{p.equipment.items.includes("kettlebell") && (
						<Question label={o.equipment.kettlebellsQ}>
							<input
								className={inputClass}
								inputMode="decimal"
								aria-label={o.equipment.kettlebellsQ}
								value={kettlebells}
								onChange={(e) => setKettlebells(e.target.value)}
							/>
						</Question>
					)}
					<Question label={o.equipment.gymQ}>
						<Segmented
							label={o.equipment.gymQ}
							value={p.equipment.gym}
							onChange={(gym) => patch({ equipment: { ...p.equipment, gym } })}
							options={(["never", "occasionally", "regularly"] as const).map(
								(v) => ({ value: v, label: o.equipment.gym[v] }),
							)}
						/>
					</Question>
				</Section>
			);
			break;
		case "start":
			body = (
				<Section title={o.start.title} intro={o.start.intro}>
					<fieldset className="space-y-2">
						<legend className="sr-only">{o.start.title}</legend>
						{tests.map((c) => (
							<label
								key={c}
								className="flex min-h-12 items-center gap-3 rounded-xl border bg-card px-3 py-2"
							>
								<input
									type="checkbox"
									className="size-5 shrink-0 accent-primary"
									checked={p.canDo?.includes(c) ?? false}
									onChange={() => patch({ canDo: toggle(p.canDo ?? [], c) })}
								/>
								{o.start.canDo[c]}
							</label>
						))}
					</fieldset>
					<Question label={o.start.focusQ} hint={o.start.focusHint}>
						<Segmented
							label={o.start.focusQ}
							value={p.focus ?? "whole"}
							onChange={(focus) => patch({ focus })}
							options={FOCUSES.map((v) => ({
								value: v,
								label: o.start.focus[v],
							}))}
						/>
					</Question>
					<p className="text-muted-foreground text-xs">{o.start.careful}</p>
				</Section>
			);
			break;
		case "schedule":
			body = (
				<Section title={o.schedule.title}>
					<Question label={o.schedule.daysQ}>
						<DayChips
							days={days}
							value={p.days}
							onToggle={(d) => patch({ days: toggle(p.days, d) })}
						/>
					</Question>
					<Question label={o.schedule.minutesQ}>
						<Segmented
							label={o.schedule.minutesQ}
							value={p.minutes}
							onChange={(minutes) => patch({ minutes })}
							options={MINUTE_BUCKETS.map((m) => ({
								value: m,
								label: o.schedule.minutes[m],
							}))}
						/>
					</Question>
					{p.equipment.gym !== "never" && p.days.length > 0 && (
						<Question label={o.schedule.gymDaysQ}>
							<DayChips
								days={days.filter((d) => p.days.includes(d.d))}
								value={p.gymDays}
								onToggle={(d) => patch({ gymDays: toggle(p.gymDays, d) })}
							/>
							{!p.gymDays.some((d) => p.days.includes(d)) && (
								<p className="mt-2 text-muted-foreground text-sm">
									{o.schedule.gymNoDay}
								</p>
							)}
						</Question>
					)}
					<Question label={o.schedule.tenMinuteQ}>
						<YesNo
							label={o.schedule.tenMinuteQ}
							value={p.tenMinute}
							onChange={(tenMinute) => patch({ tenMinute })}
						/>
					</Question>
				</Section>
			);
			break;
		case "prefs":
			body = (
				<Section title={o.prefs.title}>
					<Question label={o.prefs.likesQ}>
						<ChipRow>
							{MODALITIES.map((m) => (
								<Chip
									key={m}
									active={p.prefs.likes.includes(m)}
									onClick={() =>
										patch({
											prefs: {
												...p.prefs,
												likes: toggle(p.prefs.likes, m),
												dislikes: p.prefs.dislikes.filter((x) => x !== m),
											},
										})
									}
								>
									{o.prefs.modality[m]}
								</Chip>
							))}
						</ChipRow>
					</Question>
					<Question label={o.prefs.dislikesQ}>
						<ChipRow>
							{MODALITIES.map((m) => (
								<Chip
									key={m}
									active={p.prefs.dislikes.includes(m)}
									onClick={() =>
										patch({
											prefs: {
												...p.prefs,
												dislikes: toggle(p.prefs.dislikes, m),
												likes: p.prefs.likes.filter((x) => x !== m),
											},
										})
									}
								>
									{o.prefs.modality[m]}
								</Chip>
							))}
						</ChipRow>
					</Question>
					<Question label={o.prefs.floorQ}>
						<YesNo
							label={o.prefs.floorQ}
							value={p.prefs.floorOk}
							onChange={(floorOk) => patch({ prefs: { ...p.prefs, floorOk } })}
						/>
					</Question>
					{/* No jumping in pregnancy, whatever she prefers. */}
					{!isPregnant(p) && (
						<Question label={o.prefs.jumpQ}>
							<YesNo
								label={o.prefs.jumpQ}
								value={p.prefs.jumpOk}
								onChange={(jumpOk) => patch({ prefs: { ...p.prefs, jumpOk } })}
							/>
						</Question>
					)}
					<Question label={o.prefs.outdoorQ}>
						<Segmented
							label={o.prefs.outdoorQ}
							value={p.prefs.outdoor}
							onChange={(outdoor) => patch({ prefs: { ...p.prefs, outdoor } })}
							options={(["outdoor", "indoor", "both"] as const).map((v) => ({
								value: v,
								label: o.prefs.outdoor[v],
							}))}
						/>
					</Question>
					{runPathOffered && (
						<Question label={o.prefs.runPathQ} hint={o.prefs.runPathNote}>
							<YesNo
								label={o.prefs.runPathQ}
								value={p.runPath}
								onChange={(runPath) => patch({ runPath })}
							/>
						</Question>
					)}
				</Section>
			);
			break;
		case "habits":
			body = (
				<Section title={o.checkin.title}>
					<Question label={o.checkin.q}>
						<Segmented
							label={o.checkin.q}
							value={p.checkinMode}
							onChange={(checkinMode) => patch({ checkinMode })}
							options={(["daily", "before", "off"] as const).map((v) => ({
								value: v,
								label: o.checkin[v],
							}))}
						/>
					</Question>
					<h3 className="pt-2 font-bold text-lg">{o.cues.title}</h3>
					<p className="text-muted-foreground text-sm">{o.cues.intro}</p>
					{(["A", "B"] as const).map((label) => {
						const c = cue(label);
						return (
							<Card key={label} className="space-y-3">
								<p className="font-semibold">
									{format(o.cues.session, { label })}
								</p>
								<DayChips
									days={days.filter((d) => p.days.includes(d.d))}
									value={c.day == null ? [] : [c.day]}
									onToggle={(d) =>
										setCue(label, { day: c.day === d ? null : d })
									}
								/>
								<div className="grid grid-cols-[7rem_1fr] gap-2">
									<input
										type="time"
										aria-label={o.cues.time}
										className={inputClass}
										value={c.time}
										onChange={(e) => setCue(label, { time: e.target.value })}
									/>
									<input
										aria-label={o.cues.place}
										placeholder={o.cues.placePlaceholder}
										maxLength={60}
										className={inputClass}
										value={c.place}
										onChange={(e) => setCue(label, { place: e.target.value })}
									/>
								</div>
							</Card>
						);
					})}
				</Section>
			);
			break;
		case "privacy":
			body = (
				<Section title={o.privacy.title}>
					<ul className="list-disc space-y-2 pl-5 text-sm">
						<li>{o.privacy.owner}</li>
						<li>{o.privacy.minimal}</li>
						<li>{o.privacy.coach}</li>
					</ul>
					<Question label={o.privacy.detailedQ} hint={o.privacy.detailedHint}>
						<YesNo
							label={o.privacy.detailedQ}
							value={p.detailed}
							onChange={(detailed) => patch({ detailed })}
						/>
					</Question>
				</Section>
			);
			break;
	}

	const blockedNext = kind === "schedule" && p.days.length === 0;
	return (
		<>
			<PageHeader
				title={o.title}
				subtitle={
					goal === "health"
						? format(o.step, { n: step + 1, total: STEPS.length })
						: undefined
				}
			/>
			<div className="space-y-5 px-4 pb-6">
				{body}
				{error && (
					<p role="alert" className="text-destructive text-sm">
						{o.saveFailed}
					</p>
				)}
				<div className="flex gap-2 pt-2">
					{step > 0 && (
						<Button
							variant="ghost"
							onClick={() => setStep((s) => s - 1)}
							aria-label={o.back}
						>
							<ChevronLeft className="size-5" aria-hidden />
							{o.back}
						</Button>
					)}
					{kind === "screen" && !answered && (
						<Button variant="ghost" onClick={() => setStep((s) => s + 1)}>
							{o.skip}
						</Button>
					)}
					{step < last ? (
						<Button
							variant="primary"
							className="flex-1"
							disabled={blockedNext}
							onClick={() => {
								setStep((s) => s + 1);
								window.scrollTo(0, 0);
							}}
						>
							{o.next}
						</Button>
					) : (
						<Button
							variant="primary"
							className="flex-1"
							disabled={saving}
							onClick={() => void finish()}
						>
							{saving ? o.saving : goal === "health" ? o.finish : t.common.save}
						</Button>
					)}
				</div>
			</div>
		</>
	);
}

function Section({
	title,
	intro,
	children,
}: {
	title: string;
	intro?: string;
	children: ReactNode;
}) {
	return (
		<section className="space-y-4">
			<div>
				<h2 className="font-bold text-xl">{title}</h2>
				{intro && <p className="mt-1 text-muted-foreground text-sm">{intro}</p>}
			</div>
			{children}
		</section>
	);
}

function Question({
	label,
	hint,
	children,
}: {
	label: string;
	hint?: string;
	children: ReactNode;
}) {
	return (
		<fieldset>
			<legend className="mb-2 font-medium text-sm">{label}</legend>
			{children}
			{hint && <p className="mt-1.5 text-muted-foreground text-xs">{hint}</p>}
		</fieldset>
	);
}

const ChipRow = ({ children }: { children: ReactNode }) => (
	<div className="flex flex-wrap gap-2">{children}</div>
);

const Note = ({ children }: { children: ReactNode }) => (
	<p className="rounded-xl bg-muted p-3 text-sm">{children}</p>
);

function YesNo({
	label,
	value,
	onChange,
}: {
	label: string;
	value: boolean | null;
	onChange: (v: boolean) => void;
}) {
	const t = useT();
	return (
		<div role="radiogroup" aria-label={label} className="flex gap-2">
			{([true, false] as const).map((v) => (
				<Chip
					key={String(v)}
					role="radio"
					aria-checked={value === v}
					active={value === v}
					className="min-w-20"
					onClick={() => onChange(v)}
				>
					{v ? t.health.onboarding.yes : t.health.onboarding.no}
				</Chip>
			))}
		</div>
	);
}

function DayChips({
	days,
	value,
	onToggle,
}: {
	days: { d: Weekday; label: string }[];
	value: readonly Weekday[];
	onToggle: (d: Weekday) => void;
}) {
	return (
		<div className="flex flex-wrap gap-1.5">
			{days.map(({ d, label }) => (
				<Chip
					key={d}
					active={value.includes(d)}
					className="min-w-12 px-2 capitalize"
					onClick={() => onToggle(d)}
				>
					{label}
				</Chip>
			))}
		</div>
	);
}

function DateField({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string | null;
	onChange: (v: string | null) => void;
}) {
	return (
		<label className="block">
			<span className="mb-1.5 block font-medium text-sm">{label}</span>
			<input
				type="date"
				className={inputClass}
				value={value ?? ""}
				onChange={(e) => onChange(e.target.value || null)}
			/>
		</label>
	);
}
