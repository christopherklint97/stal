import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Dumbbell, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { HarderButton, HarderSheet } from "#/components/harder.tsx";
import { HowToSheet } from "#/components/how-to.tsx";
import { SyncStatus } from "#/components/sync-status.tsx";
import {
	Button,
	buttonClass,
	EmptyState,
	Field,
	inputClass,
	Segmented,
	Sheet,
} from "#/components/ui.tsx";
import {
	EntryCard,
	type HealthEntry,
} from "#/components/workout/entry-card.tsx";
import { EntryMenu } from "#/components/workout/entry-menu.tsx";
import { ExercisePicker } from "#/components/workout/exercise-picker.tsx";
import { SetMenu } from "#/components/workout/set-menu.tsx";
import { WarmupSheet } from "#/components/workout/warmup-sheet.tsx";
import type { Group } from "#/engine/comeback.ts";
import { groupOf } from "#/engine/groups.ts";
import { hasHarder } from "#/engine/health/ladders.ts";
import type { PlannedExercise } from "#/engine/health/session.ts";
import { headline } from "#/engine/records.ts";
import { addedKg, isBodyweightLoad } from "#/engine/settings.ts";
import { holdResult, isOneSided, isTimedEntry } from "#/engine/timed.ts";
import { useNow } from "#/hooks/use-now.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ActiveSession, HealthDto } from "#/lib/api-types.ts";
import {
	cancelHold,
	commit,
	endHold,
	getState,
	showPr,
	startHold,
	startTimer,
	stopTimer,
	useApp,
	workoutCtx,
} from "#/lib/app-store.ts";
import { unlockAudio } from "#/lib/beep.ts";
import { useExerciseMap } from "#/lib/hooks.ts";
import {
	addExercise,
	addSet,
	addWarmups,
	deleteSet,
	discardSession,
	editSet,
	effortUiOf,
	effortUserOf,
	finishSession,
	generalWarmupEntry,
	prsFor,
	rateEntry,
	removeExercise,
	restAfter,
	type Step,
	setModeOf,
	setsOf,
	swapExercise,
	swapPlanned,
	toggleComplete,
	updateEntry,
	updateSession,
	updateSet,
} from "#/lib/workout.ts";

export const Route = createFileRoute("/workout")({ component: WorkoutPage });

/** The planned exercise behind a Health & energy entry (for tempo and "each side"). */
function plannedFor(
	health: HealthDto | null,
	planItem: string | null,
	slot: string | null,
	exerciseId: string,
): PlannedExercise | null {
	if (!health || !planItem || !slot) return null;
	const plan = health.sessions[planItem.split(":")[1] ?? ""];
	if (!plan) return null;
	const match = (e: PlannedExercise) =>
		e.slot === slot && e.exerciseId === exerciseId;
	return (
		plan.full.exercises.find(match) ?? plan.short.exercises.find(match) ?? null
	);
}

/** Run a transition on the latest state (taps can arrive faster than renders). */
function apply(fn: (s: ActiveSession) => Step | null) {
	const s = getState().active;
	if (!s) return null;
	const step = fn(s);
	if (step) void commit(step);
	return step;
}

function WorkoutPage() {
	const t = useT();
	const ready = useApp((s) => s.ready);
	const active = useApp((s) => s.active);
	const boot = useApp((s) => s.boot);
	const hold = useApp((s) => s.hold);
	const exercises = useExerciseMap();
	const navigate = useNavigate();
	const now = useNow(30_000);
	const stoppedAt = useRef(0);
	const [setMenu, setSetMenu] = useState<string | null>(null);
	const [entryMenu, setEntryMenu] = useState<string | null>(null);
	const [warmupFor, setWarmupFor] = useState<string | null>(null);
	const [picker, setPicker] = useState<
		{ mode: "add" } | { mode: "swap"; entryId: string } | null
	>(null);
	const [finishing, setFinishing] = useState(false);
	const [howTo, setHowTo] = useState<string | null>(null);
	const [harderFor, setHarderFor] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<Feedback>({});

	const entries = useMemo(
		() => [...(active?.entries ?? [])].sort((a, b) => a.position - b.position),
		[active?.entries],
	);

	if (!ready) return null;
	if (!active || !boot)
		return (
			<EmptyState
				icon={<Dumbbell className="size-8" />}
				title={t.workout.noneTitle}
				body={t.workout.noneBody}
			>
				<Link to="/" className={buttonClass("primary", "lg")}>
					{t.common.backToToday}
				</Link>
			</EmptyState>
		);

	// A clock whose set was removed or ticked by hand doesn't hold up the others.
	const running =
		active.sets.find(
			(s) => s.id === hold.running?.setId && s.completedAt == null,
		) != null
			? hold.running
			: null;
	const name = (exerciseId: string) =>
		exercises.get(exerciseId)?.name ?? exerciseId;
	const doneSets = active.sets.filter(
		(s) => s.completedAt != null && s.setType !== "warmup",
	);
	const openSets = active.sets.filter((s) => s.completedAt == null).length;
	const trainedGroups = [
		...new Set(
			doneSets
				.map((x) => groupOf(exercises.get(x.exerciseId)?.primary ?? []))
				.filter((g): g is Group => g != null),
		),
	];
	const selectedSet = active.sets.find((s) => s.id === setMenu) ?? null;
	const selectedEntry = active.entries.find((e) => e.id === entryMenu) ?? null;
	const warmupEntry = active.entries.find((e) => e.id === warmupFor) ?? null;
	const generalWarmup = generalWarmupEntry(active);
	// A Health & energy strength slot (`pattern@level`) can go one rung up, where there is one.
	const harderSlot = (entryId: string | null) => {
		const e = active.entries.find((x) => x.id === entryId);
		return e?.progression === "health" &&
			e.slot?.includes("@") &&
			hasHarder(e.slot, e.exerciseId, boot.health?.noBarbell)
			? e.slot
			: null;
	};
	const profile = boot.health?.profile;
	const plain = !profile?.detailed;
	const effortUser = effortUserOf(boot);
	const healthOf = (
		entry: (typeof entries)[number],
	): HealthEntry | undefined =>
		entry.progression === "health"
			? {
					bands: profile?.equipment.bands ?? [],
					plain,
					planned: plannedFor(
						boot.health,
						active.session.planItem ?? null,
						entry.slot ?? null,
						entry.exerciseId,
					),
					onEffort: (effort) =>
						apply((s) => updateEntry(s, entry.id, { effort }, Date.now())),
				}
			: undefined;
	// No RPE/RIR scale in the set menu: Health & energy in plain words, including exercises
	// she added or swapped in (they get a strength mode).
	const selectedEntryOfSet = active.entries.find(
		(e) => e.id === selectedSet?.sessionExerciseId,
	);
	// Holds and carries get no RPE/RIR scale either (effortUiOf).
	const effortUi = (entry: (typeof active.entries)[number]) =>
		effortUiOf(
			entry,
			setsOf(active, entry.id),
			exercises.get(entry.exerciseId),
			effortUser,
		);
	const selectedHealth =
		selectedEntryOfSet != null && !effortUi(selectedEntryOfSet).scale;

	function complete(setId: string) {
		unlockAudio();
		const s = getState().active;
		const b = getState().boot;
		if (!s || !b) return;
		// Bodyweight work ("bw" mode, as the entry shows): no weight is bodyweight alone.
		const cur = s.sets.find((x) => x.id === setId);
		const entry = s.entries.find((e) => e.id === cur?.sessionExerciseId);
		const bodyweight =
			entry != null &&
			setModeOf(
				setsOf(s, entry.id),
				exercises.get(entry.exerciseId),
				entry.progression === "health",
			) === "bw";
		const step = toggleComplete(s, setId, Date.now(), bodyweight);
		void commit(step);
		if (!step.completed) return;
		const set = step.state.sets.find((x) => x.id === setId);
		if (!set) return;
		// No record pop-ups for Health & energy entries (research 05 §4.2).
		const healthEntry =
			step.state.entries.find((e) => e.id === set.sessionExerciseId)
				?.progression === "health";
		const hit = healthEntry ? null : headline(prsFor(step.state, b, setId));
		if (hit)
			showPr({
				id: setId,
				exerciseName: name(set.exerciseId),
				hit,
				weightKg: set.weightKg ?? 0,
				reps: set.reps ?? 0,
			});
		const rest = restAfter(step.state, setId);
		if (rest.seconds > 0)
			void startTimer(rest.seconds, name(set.exerciseId), s.session.id);
	}

	/** Stop the clock of a hold or carry: its seconds are saved and the set ticked. */
	function stopHold(setId: string, held: number) {
		stoppedAt.current = Date.now();
		const second = getState().hold.otherSide.includes(setId);
		const cur = getState().active?.sets.find((x) => x.id === setId);
		if (!cur || cur.completedAt != null) return void cancelHold();
		const { seconds, done } = holdResult({
			held,
			before: second ? (cur.seconds ?? null) : null,
			oneSided: isOneSided(cur.exerciseId),
		});
		apply((s) => updateSet(s, setId, { seconds }, Date.now()));
		void endHold(setId, done);
		if (done) complete(setId);
	}

	// Bodyweight work with no weight added on its first working set: nothing to warm up to.
	function bodyweightAlone(entry: (typeof entries)[number]) {
		if (!active || !isBodyweightLoad(exercises.get(entry.exerciseId)))
			return false;
		const first = setsOf(active, entry.id).find((x) => x.setType !== "warmup");
		return addedKg(first?.weightKg ?? first?.targetWeightKg) == null;
	}

	function supersetNext(entryId: string) {
		const entry = entries.find((e) => e.id === entryId);
		if (!entry?.supersetGroup) return null;
		const group = entries.filter(
			(e) => e.supersetGroup === entry.supersetGroup,
		);
		const i = group.findIndex((e) => e.id === entryId);
		return i >= 0 && i < group.length - 1
			? name(group[i + 1].exerciseId)
			: null;
	}

	return (
		<>
			<header className="flex items-center gap-2 px-4 pt-4 pb-3">
				<div className="min-w-0 flex-1">
					<h1 className="truncate font-bold text-2xl tracking-tight">
						{active.session.title}
					</h1>
					<p className="tabular text-muted-foreground text-sm">
						{fmt.duration(now - active.session.startedAt)} ·{" "}
						{format(t.workout.setsDone, { n: doneSets.length })}
					</p>
				</div>
				<SyncStatus />
				<Button variant="primary" onClick={() => setFinishing(true)}>
					{t.workout.finish}
				</Button>
			</header>
			<div className="space-y-3 px-3">
				{entries.length === 0 && (
					<p className="px-2 py-6 text-center text-muted-foreground">
						{t.workout.emptyHint}
					</p>
				)}
				{entries.map((entry) => (
					<EntryCard
						key={entry.id}
						entry={entry}
						exercise={exercises.get(entry.exerciseId)}
						sets={setsOf(active, entry.id)}
						last={boot.lastPerformance[entry.exerciseId]}
						supersetNext={supersetNext(entry.id)}
						onSetChange={(setId, patch) =>
							apply((s) =>
								editSet(
									s,
									{
										settings: boot.settings,
										exercises,
										recentE1rms: boot.recentE1rms,
									},
									setId,
									patch,
									Date.now(),
								),
							)
						}
						generalWarmup={entry.id === generalWarmup}
						onToggle={(setId) => {
							// The tick takes Stop's place: the second tap of a double tap isn't for it.
							if (Date.now() - stoppedAt.current > 500) complete(setId);
						}}
						onSetMenu={setSetMenu}
						onAddSet={() => apply((s) => addSet(s, entry.id, Date.now()))}
						onMenu={() => setEntryMenu(entry.id)}
						onHowTo={() => setHowTo(entry.exerciseId)}
						rest={{
							onStart: () => {
								unlockAudio();
								void startTimer(
									entry.restSeconds,
									name(entry.exerciseId),
									active.session.id,
								);
							},
							onChange: (restSeconds) =>
								apply((s) =>
									updateEntry(s, entry.id, { restSeconds }, Date.now()),
								),
						}}
						hold={{
							running,
							otherSide: hold.otherSide,
							onStart: (setId) => {
								unlockAudio();
								void startHold(setId);
							},
							onStop: stopHold,
							onCancel: () => void cancelHold(),
						}}
						health={healthOf(entry)}
						plainEffort={!effortUi(entry).scale}
						onRate={
							effortUi(entry).quick
								? (rir, last) =>
										apply((s) => rateEntry(s, entry.id, rir, Date.now(), last))
								: undefined
						}
					/>
				))}
				<Button
					size="lg"
					className="w-full"
					onClick={() => setPicker({ mode: "add" })}
				>
					<Plus className="size-5" aria-hidden />
					{t.workout.addExercise}
				</Button>
				<Field label={t.workout.sessionNote} className="pt-2">
					<textarea
						className={`${inputClass} h-20 py-2`}
						maxLength={2000}
						value={active.session.notes}
						onChange={(e) =>
							apply((s) =>
								updateSession(s, { notes: e.target.value }, Date.now()),
							)
						}
					/>
				</Field>
			</div>

			<SetMenu
				key={selectedSet?.id ?? "none"}
				set={selectedSet}
				plain={selectedHealth}
				open={selectedSet != null}
				onOpenChange={(o) => !o && setSetMenu(null)}
				onChange={(patch) =>
					selectedSet &&
					apply((s) => updateSet(s, selectedSet.id, patch, Date.now()))
				}
				onDelete={() => {
					if (selectedSet)
						apply((s) => deleteSet(s, selectedSet.id, Date.now()));
					setSetMenu(null);
				}}
			/>
			<EntryMenu
				entry={selectedEntry}
				name={selectedEntry ? name(selectedEntry.exerciseId) : ""}
				noWarmup={
					selectedEntry != null &&
					(isTimedEntry(
						setsOf(active, selectedEntry.id),
						exercises.get(selectedEntry.exerciseId),
						selectedEntry,
					) ||
						bodyweightAlone(selectedEntry))
				}
				open={selectedEntry != null}
				onOpenChange={(o) => !o && setEntryMenu(null)}
				onWarmup={() => {
					setWarmupFor(entryMenu);
					setEntryMenu(null);
				}}
				onSwap={() => {
					if (entryMenu) setPicker({ mode: "swap", entryId: entryMenu });
					setEntryMenu(null);
				}}
				onHarder={
					harderSlot(entryMenu)
						? () => {
								setHarderFor(entryMenu);
								setEntryMenu(null);
							}
						: undefined
				}
				onChange={(patch) =>
					selectedEntry &&
					apply((s) => updateEntry(s, selectedEntry.id, patch, Date.now()))
				}
				onRemove={() => {
					if (selectedEntry)
						apply((s) => removeExercise(s, selectedEntry.id, Date.now()));
					setEntryMenu(null);
				}}
			/>
			<WarmupSheet
				open={warmupEntry != null}
				onOpenChange={(o) => !o && setWarmupFor(null)}
				session={active}
				entry={warmupEntry}
				exercise={
					warmupEntry ? exercises.get(warmupEntry.exerciseId) : undefined
				}
				exercises={exercises}
				settings={boot.settings}
				e1rmKg={
					warmupEntry
						? (boot.recentE1rms[warmupEntry.exerciseId]?.at(-1) ?? null)
						: null
				}
				onAdd={(sets) =>
					warmupEntry &&
					apply((s) => addWarmups(s, warmupEntry.id, sets, Date.now()))
				}
			/>
			<ExercisePicker
				open={picker != null}
				onOpenChange={(o) => !o && setPicker(null)}
				title={
					picker?.mode === "swap" ? t.workout.swapTitle : t.workout.addExercise
				}
				onPick={(e) => {
					const ctx = workoutCtx();
					if (!ctx || !picker) return;
					if (picker.mode === "add") apply((s) => addExercise(s, ctx, e.id));
					else apply((s) => swapExercise(s, ctx, picker.entryId, e.id));
				}}
				extra={
					picker?.mode === "swap" && harderSlot(picker.entryId) ? (
						<HarderButton
							onClick={() => {
								setHarderFor(picker.entryId);
								setPicker(null);
							}}
						/>
					) : undefined
				}
			/>
			<HarderSheet
				slot={harderSlot(harderFor)}
				at={active.session.startedAt}
				onOpenChange={(o) => !o && setHarderFor(null)}
				onApplied={(planned) => {
					const id = harderFor;
					if (id) apply((s) => swapPlanned(s, id, planned, Date.now()));
				}}
			/>
			<HowToSheet
				exerciseId={howTo}
				onOpenChange={(o) => !o && setHowTo(null)}
			/>
			<Sheet
				open={finishing}
				onOpenChange={setFinishing}
				title={t.workout.finishTitle}
			>
				<div className="space-y-3">
					{/* Pump and soreness per muscle group is strength-programme detail. */}
					{!active.session.planItem && (
						<MuscleCheck
							groups={trainedGroups}
							value={feedback}
							onChange={setFeedback}
						/>
					)}
					<p className="text-sm">
						{format(t.workout.finishSummary, { n: doneSets.length })}
						{openSets > 0 &&
							` ${format(t.workout.finishDrops, { n: openSets })}`}
					</p>
					<Button
						variant="primary"
						size="lg"
						className="w-full"
						onClick={() => {
							const s = getState().active;
							if (!s) return;
							setFinishing(false);
							void stopTimer({ cancelPush: true });
							const now = Date.now();
							const fb = Object.keys(feedback).length
								? updateSession(s, { muscleFeedback: feedback }, now)
								: null;
							void (fb ? commit(fb) : Promise.resolve())
								.then(() => commit(finishSession(fb?.state ?? s, now)))
								.then(() =>
									navigate({
										to: "/history/$id",
										params: { id: s.session.id },
									}),
								);
						}}
					>
						{t.workout.finishConfirm}
					</Button>
					<Button
						variant="danger"
						className="w-full"
						onClick={() => {
							if (!window.confirm(t.workout.discardConfirm)) return;
							const s = getState().active;
							if (!s) return;
							setFinishing(false);
							void stopTimer({ cancelPush: true });
							void commit(discardSession(s, Date.now())).then(() =>
								navigate({ to: "/" }),
							);
						}}
					>
						{t.workout.discard}
					</Button>
				</div>
			</Sheet>
		</>
	);
}

type Feedback = Record<string, { soreness?: number; pump?: number }>;

/** End-of-session soreness/pump check-in per trained group (0–3, optional). */
function MuscleCheck({
	groups,
	value,
	onChange,
}: {
	groups: Group[];
	value: Feedback;
	onChange: (v: Feedback) => void;
}) {
	const t = useT();
	if (groups.length === 0) return null;
	const scale = t.workout.scale.map((label, i) => ({ value: i, label }));
	const pick = (g: Group, key: "soreness" | "pump", label: string) => (
		<div className="flex items-center gap-2">
			<span className="w-10 shrink-0 text-muted-foreground text-xs">
				{label}
			</span>
			<div className="flex-1">
				<Segmented
					label={`${t.group[g]}: ${label}`}
					value={value[g]?.[key] ?? -1}
					options={scale}
					onChange={(v) =>
						onChange({ ...value, [g]: { ...value[g], [key]: v } })
					}
				/>
			</div>
		</div>
	);
	return (
		<details className="rounded-xl border px-3 py-2">
			<summary className="min-h-10 cursor-pointer py-2 font-semibold text-sm">
				{t.workout.muscleCheck}
			</summary>
			<p className="mb-2 text-muted-foreground text-xs">
				{t.workout.muscleCheckHelp}
			</p>
			<ul className="space-y-3 pb-1">
				{groups.map((g) => (
					<li key={g} className="space-y-1">
						<p className="font-semibold text-sm">{t.group[g]}</p>
						{pick(g, "soreness", t.workout.soreness)}
						{pick(g, "pump", t.workout.pump)}
					</li>
				))}
			</ul>
		</details>
	);
}
