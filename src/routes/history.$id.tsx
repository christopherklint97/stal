import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Pencil, Trophy, WifiOff } from "lucide-react";
import { useRef, useState } from "react";
import { NextTimeCard } from "#/components/adapt.tsx";
import { CompareCard } from "#/components/compare.tsx";
import { Button, Card, EmptyState, PageHeader } from "#/components/ui.tsx";
import { NumInput } from "#/components/workout/num-input.tsx";
import { QuickEffort } from "#/components/workout/quick-effort.tsx";
import { SetMenu } from "#/components/workout/set-menu.tsx";
import { lastSetAt, workoutMs } from "#/engine/duration.ts";
import { PR_PRIORITY } from "#/engine/records.ts";
import { isBodyweightLoad } from "#/engine/settings.ts";
import { isTimedEntry, isTimedSet, tonnageOf } from "#/engine/timed.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { ActiveSession, SessionDetail } from "#/lib/api-types.ts";
import {
	getState,
	outbox,
	refresh,
	scheduleFlush,
	takeStale,
	useApp,
} from "#/lib/app-store.ts";
import { useExerciseMap, useFetch } from "#/lib/hooks.ts";
import { setView } from "#/lib/set-view.ts";
import type { SetRow } from "#/lib/sync-ops.ts";
import {
	deleteSet,
	effortUiOf,
	effortUserOf,
	rateEntry,
	type Step,
	setModeOf,
	updateSet,
} from "#/lib/workout.ts";

/** The detail as the logger's session shape, so edits use the same transitions. */
function asSession(d: SessionDetail): ActiveSession {
	return {
		session: d.session,
		entries: d.entries.map(({ name: _n, sets: _s, ...e }) => e),
		sets: d.entries.flatMap((e) => e.sets),
	};
}

export const Route = createFileRoute("/history/$id")({
	component: SessionPage,
});

function SessionPage() {
	const { id } = Route.useParams();
	const t = useT();
	const navigate = useNavigate();
	const { data, error, reload } = useFetch<SessionDetail>(
		`/api/sessions/${id}`,
	);
	const exercises = useExerciseMap();
	const boot = useApp((s) => s.boot);
	const effortUser = effortUserOf(boot ?? { goal: null, health: null });
	// Editing a finished workout: the same set transitions and outbox as the logger. The draft
	// stays on screen until the server has the edits (offline: until they sync).
	const [editing, setEditing] = useState(false);
	const [draft, setDraftState] = useState<ActiveSession | null>(null);
	const draftRef = useRef<ActiveSession | null>(null);
	const [menuSet, setMenuSet] = useState<string | null>(null);
	const [offline, setOffline] = useState(false);
	// Rows edited here, to tell if the server kept a newer or deleted copy instead.
	const editedRef = useRef(new Set<string>());
	const [stale, setStale] = useState(false);
	const setDraft = (d: ActiveSession | null) => {
		draftRef.current = d;
		setDraftState(d);
	};

	if (error && !data)
		return (
			<EmptyState
				icon={<WifiOff className="size-8" />}
				title={t.common.offlineTitle}
				body={t.history.detailOffline}
			>
				<Button onClick={reload}>{t.common.retry}</Button>
			</EmptyState>
		);
	if (!data) return null;
	const { session, decision, previous } = data;
	// No record chasing on the Health & energy goal.
	const prs = effortUser.healthGoal ? [] : data.prs;
	const names = new Map(data.entries.map((e) => [e.id, e.name]));
	const shown = draft ?? asSession(data);
	const entries = [...shown.entries]
		.sort((a, b) => a.position - b.position)
		.map((e) => ({
			...e,
			name: names.get(e.id) ?? e.exerciseId,
			sets: shown.sets
				.filter((s) => s.sessionExerciseId === e.id)
				.sort((a, b) => a.position - b.position),
		}));
	const selectedSet = shown.sets.find((s) => s.id === menuSet) ?? null;
	const selectedEntry = selectedSet
		? entries.find((e) => e.id === selectedSet.sessionExerciseId)
		: undefined;
	const timedEntry = (e: (typeof entries)[number]) =>
		isTimedEntry(e.sets, exercises.get(e.exerciseId), e);
	// RPE/RIR scale and quick rating per exercise: none for holds and carries (effortUiOf).
	const effortUi = (e: (typeof entries)[number]) =>
		effortUiOf(e, e.sets, exercises.get(e.exerciseId), effortUser);

	function edit(fn: (s: ActiveSession) => Step) {
		const cur = draftRef.current;
		if (!cur) return;
		const step = fn(cur);
		if (step.changes.length === 0) return;
		setDraft(step.state);
		for (const c of step.changes) {
			editedRef.current.add(c.row.id);
			void outbox.enqueue(c.kind, c.row);
		}
		scheduleFlush();
	}

	async function doneEditing() {
		setEditing(false);
		setMenuSet(null);
		// Send the edits, then read back the stored e1RMs, records and next time's loads.
		await refresh();
		const pending = getState().sync.pending > 0;
		setOffline(pending);
		// Changed or deleted on another device first: the server's copy wins, and we say so.
		setStale(takeStale(editedRef.current));
		if (!pending) {
			editedRef.current.clear();
			setDraft(null);
		}
		reload();
	}
	// One badge per set: its headline record (e1RM first), plus how many more it set.
	const prBySet = new Map<string, { kind: string; more: number }>();
	for (const kind of PR_PRIORITY)
		for (const p of prs.filter((x) => x.kind === kind)) {
			const cur = prBySet.get(p.setLogId);
			prBySet.set(
				p.setLogId,
				cur ? { ...cur, more: cur.more + 1 } : { kind, more: 0 },
			);
		}
	const done = entries
		.flatMap((e) => e.sets)
		.filter(
			(s) =>
				s.setType !== "warmup" && s.deletedAt == null && s.completedAt != null,
		);
	// Holds and carries have no kg: they count as sets, not towards the volume.
	const volume = tonnageOf(done, (s) => exercises.get(s.exerciseId));

	async function remove() {
		if (!window.confirm(t.history.deleteConfirm)) return;
		const now = Date.now();
		// Deleting goes through the same queue as logging, so it works offline too.
		await outbox.enqueue("session", {
			...session,
			deletedAt: now,
			updatedAt: now,
		});
		scheduleFlush(0);
		await refresh();
		await navigate({ to: "/history" });
	}

	return (
		<>
			<PageHeader
				title={session.title}
				subtitle={`${fmt.date(session.startedAt, { weekday: "long", day: "numeric", month: "long" })} · ${fmt.time(session.startedAt)}`}
			/>
			<div className="space-y-3 px-4 pb-6">
				<div className="grid grid-cols-3 gap-2 text-center">
					<Stat
						label={t.history.duration}
						value={
							session.endedAt
								? fmt.duration(
										workoutMs({ ...session, lastSetAt: lastSetAt(done) }),
									)
								: "–"
						}
					/>
					<Stat label={t.history.sets} value={String(done.length)} />
					<Stat label={t.history.volume} value={`${fmt.int(volume)} kg`} />
				</div>
				{prs.length > 0 && (
					<p className="flex items-center gap-2 rounded-xl bg-primary px-3 py-2 font-semibold text-primary-foreground text-sm">
						<Trophy className="size-4" aria-hidden />
						{format(t.history.prs, { n: prBySet.size })}
					</p>
				)}
				{previous && !editing && (
					<CompareCard
						startedAt={session.startedAt}
						entries={entries}
						previous={previous}
						exercises={exercises}
					/>
				)}
				{decision && decision.exercises.length > 0 && !editing && (
					<NextTimeCard decision={decision} />
				)}
				{session.endedAt != null &&
					(editing ? (
						<div className="flex items-center gap-2 rounded-xl bg-muted px-3 py-2">
							<p className="flex-1 text-sm">{t.history.editHelp}</p>
							<Button variant="primary" onClick={() => void doneEditing()}>
								{t.history.editDone}
							</Button>
						</div>
					) : (
						<Button
							className="w-full"
							onClick={() => {
								setDraft(draft ?? asSession(data));
								setOffline(false);
								setStale(false);
								setEditing(true);
							}}
						>
							<Pencil className="size-4" aria-hidden />
							{t.history.edit}
						</Button>
					))}
				{offline && !editing && (
					<p className="text-muted-foreground text-sm">
						{t.history.editOffline}
					</p>
				)}
				{stale && !editing && (
					<p role="status" className="text-muted-foreground text-sm">
						{t.history.editStale}
					</p>
				)}
				{entries
					.filter((e) => e.sets.length > 0)
					.map((e) =>
						editing ? (
							<EditEntry
								key={e.id}
								name={e.name}
								sets={e.sets}
								mode={setModeOf(
									e.sets,
									exercises.get(e.exerciseId),
									e.progression === "health",
								)}
								onSet={(setId, patch) =>
									edit((s) => updateSet(s, setId, patch, Date.now()))
								}
								onMenu={setMenuSet}
								plainEffort={!effortUi(e).scale}
								onRate={
									effortUi(e).quick
										? (rir, last) =>
												edit((s) => rateEntry(s, e.id, rir, Date.now(), last))
										: undefined
								}
							/>
						) : (
							<Card key={e.id}>
								<Link
									to="/exercises/$id"
									params={{ id: e.exerciseId }}
									className="font-semibold text-primary-ink"
								>
									{e.name}
								</Link>
								<ol className="mt-2 space-y-1">
									{e.sets.map((s, i) => {
										const pr = prBySet.get(s.id);
										// A hold reads "60 s", never "– kg × –", and no RIR even if one is stored;
										// bodyweight work "BW × 10" or "+10 kg × 8".
										const view = setView(
											s,
											timedEntry(e) || isTimedSet(s),
											t,
											isBodyweightLoad(exercises.get(e.exerciseId)),
										);
										return (
											<li
												key={s.id}
												className="tabular flex items-center gap-3 text-sm"
											>
												<span className="w-6 text-muted-foreground">
													{t.setTypeShort[s.setType] || i + 1}
												</span>
												<span className="font-medium">{view.value}</span>
												{effortUi(e).scale &&
													view.effort.map((x) => (
														<span key={x} className="text-muted-foreground">
															{x}
														</span>
													))}
												{pr && (
													<span className="ml-auto inline-flex items-center gap-1 font-semibold text-primary-ink text-xs">
														<Trophy className="size-3.5" aria-hidden />
														{format(
															pr.more > 0 ? t.history.prMore : "{label}",
															{
																label:
																	t.prKind[pr.kind as keyof typeof t.prKind] ??
																	pr.kind,
																n: pr.more,
															},
														)}
													</span>
												)}
											</li>
										);
									})}
								</ol>
								{e.notes && (
									<p className="mt-2 text-muted-foreground text-sm">
										{e.notes}
									</p>
								)}
							</Card>
						),
					)}
				{session.notes && (
					<Card>
						<p className="text-sm whitespace-pre-wrap">{session.notes}</p>
					</Card>
				)}
				<Button
					variant="danger"
					className="w-full"
					onClick={() => void remove()}
				>
					{t.history.delete}
				</Button>
			</div>
			<SetMenu
				key={selectedSet?.id ?? "none"}
				set={selectedSet}
				// Health & energy in plain words: her effort chips, no RPE/RIR scale.
				plain={selectedEntry != null && !effortUi(selectedEntry).scale}
				open={editing && selectedSet != null}
				onOpenChange={(o) => !o && setMenuSet(null)}
				onChange={(patch) =>
					selectedSet &&
					edit((s) => updateSet(s, selectedSet.id, patch, Date.now()))
				}
				onDelete={() => {
					if (selectedSet)
						edit((s) => deleteSet(s, selectedSet.id, Date.now()));
					setMenuSet(null);
				}}
			/>
		</>
	);
}

/** One exercise of a finished workout, editable: weight, reps, effort (set menu), quick rating. */
function EditEntry({
	name,
	sets,
	mode,
	onSet,
	onMenu,
	plainEffort,
	onRate,
}: {
	name: string;
	sets: SetRow[];
	mode: ReturnType<typeof setModeOf>;
	onSet: (
		setId: string,
		patch: Partial<Pick<SetRow, "weightKg" | "reps" | "seconds">>,
	) => void;
	onMenu: (setId: string) => void;
	/** No RPE/RIR scale (src/lib/workout.ts showsEffortScale). */
	plainEffort: boolean;
	onRate?: (rir: number, last: number | null) => void;
}) {
	const t = useT();
	let n = 0;
	return (
		<Card className="px-2 pb-2">
			<p className="px-2 font-semibold">{name}</p>
			<ul className="mt-2 space-y-1">
				{sets.map((s) => {
					const warm = s.setType === "warmup";
					if (!warm) n++;
					const index = warm ? 0 : n;
					const effort = plainEffort
						? null
						: s.rir != null
							? format(t.common.rir, { n: s.rir })
							: s.rpe != null
								? format(t.common.rpe, { n: s.rpe })
								: null;
					return (
						<li
							key={s.id}
							className="grid grid-cols-[2.75rem_1fr_auto_1fr] items-center gap-1.5"
						>
							<button
								type="button"
								onClick={() => onMenu(s.id)}
								aria-label={format(t.workout.setOptions, { n: index })}
								className="flex h-12 flex-col items-center justify-center rounded-xl font-bold"
							>
								<span className="leading-none">
									{t.setTypeShort[s.setType] || index}
								</span>
								{!plainEffort && (
									<span
										className={
											effort
												? "mt-0.5 font-medium text-[10px] text-muted-foreground leading-none"
												: "mt-0.5 rounded-sm border border-dashed px-0.5 font-medium text-[10px] text-primary-ink leading-tight"
										}
									>
										{effort ?? (warm ? "" : t.workout.effortHint)}
									</span>
								)}
							</button>
							{mode === "kg" || mode === "bw" ? (
								<>
									<NumInput
										label={format(
											mode === "bw"
												? t.workout.addedWeightOf
												: t.workout.weightOf,
											{ n: index },
										)}
										value={s.weightKg}
										ghost={s.targetWeightKg}
										// Bodyweight work: empty reads as bodyweight alone.
										empty={mode === "bw" ? t.workout.bw : undefined}
										onChange={(v) => onSet(s.id, { weightKg: v })}
									/>
									<span className="text-muted-foreground" aria-hidden>
										×
									</span>
								</>
							) : (
								<span className="col-span-2" />
							)}
							{mode === "time" ? (
								<NumInput
									label={format(t.health.logger.secondsOf, { n: index })}
									value={s.seconds ?? null}
									ghost={s.targetSeconds ?? null}
									decimals={false}
									onChange={(v) => onSet(s.id, { seconds: v })}
								/>
							) : mode === "kg" || mode === "bw" || mode === "reps" ? (
								<NumInput
									label={format(t.workout.repsOf, { n: index })}
									value={s.reps}
									ghost={s.targetReps}
									decimals={false}
									onChange={(v) => onSet(s.id, { reps: v })}
								/>
							) : (
								<span className="tabular text-center font-semibold">
									{s.reps ?? "–"}
								</span>
							)}
						</li>
					);
				})}
			</ul>
			{onRate && <QuickEffort sets={sets} onRate={onRate} />}
		</Card>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-2xl border bg-card px-2 py-3">
			<div className="tabular font-bold text-lg">{value}</div>
			<div className="text-muted-foreground text-xs">{label}</div>
		</div>
	);
}
