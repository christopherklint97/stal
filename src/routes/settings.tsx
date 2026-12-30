import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, Download, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { saveHealthProfile } from "#/components/health.tsx";
import { usePwa } from "#/components/pwa.tsx";
import {
	Button,
	buttonClass,
	Card,
	Field,
	inputClass,
	PageHeader,
	Segmented,
	Stepper,
} from "#/components/ui.tsx";
import { URGENT_SCREEN } from "#/engine/health/profile.ts";
import type { GymSettings, UiPrefs } from "#/engine/settings.ts";
import { type ThemePref, useTheme } from "#/hooks/use-theme.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import type { Locale } from "#/i18n/locale.ts";
import { ApiError, api } from "#/lib/api.ts";
import type { CoachStatus, GarminDto } from "#/lib/api-types.ts";
import {
	flush,
	logout,
	NONE,
	refresh,
	retryDead,
	setLanguage,
	updateBoot,
	useApp,
} from "#/lib/app-store.ts";
import { useFetch, useUi } from "#/lib/hooks.ts";

export const Route = createFileRoute("/settings")({ component: SettingsPage });

function Section({
	id,
	title,
	children,
}: {
	id?: string;
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section id={id} aria-labelledby={`${id ?? title}-h`} className="space-y-3">
			<h2
				id={`${id ?? title}-h`}
				className="px-1 font-semibold text-muted-foreground text-sm"
			>
				{title}
			</h2>
			<Card className="space-y-4">{children}</Card>
		</section>
	);
}

function SettingsPage() {
	const t = useT();
	const { theme, setTheme } = useTheme();
	const stored = useApp((s) => s.boot?.settings ?? null);
	const ui = useUi();
	const health = useApp((s) => s.boot?.goal === "health");
	// Bar, plates and stack steps only matter at a gym (research 05 §2.3).
	const atGym = useApp(
		(s) => s.boot?.health?.profile.equipment.gym !== "never",
	);
	const sync = useApp((s) => s.sync);
	const { push } = usePwa();
	const [gym, setGym] = useState<GymSettings | null>(stored);
	useEffect(() => setGym(stored), [stored]);
	const dirty = gym != null && JSON.stringify(gym) !== JSON.stringify(stored);

	async function saveGym() {
		if (!gym) return;
		try {
			const saved = await api<GymSettings>("/api/settings", {
				method: "PUT",
				body: gym,
			});
			await updateBoot((b) => ({ ...b, settings: saved }));
			// The programme's rests follow the settings: a workout started now needs the new ones.
			await refresh();
			toast.success(t.settings.saved);
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	async function testPush() {
		try {
			const { sent } = await api<{ sent: number }>("/api/push/test", {
				body: {},
			});
			if (sent === 0) toast.error(t.settings.pushNoDevice);
		} catch {
			toast.error(t.common.needsConnection);
		}
	}

	return (
		<>
			<PageHeader title={t.settings.title} />
			<div className="space-y-6 px-4 pb-8">
				<AccountSettings />
				<GoalSettings />

				<Section title={t.settings.appearance}>
					<Segmented<ThemePref>
						label={t.settings.theme}
						value={theme}
						onChange={setTheme}
						options={[
							{ value: "dark", label: t.settings.dark },
							{ value: "light", label: t.settings.light },
							{ value: "system", label: t.settings.system },
						]}
					/>
				</Section>

				<ShowSettings />

				{gym && ui.gym && (
					<Section id="gym" title={t.settings.gym}>
						{!atGym && (
							<p className="text-muted-foreground text-sm">
								{t.settings.gymHomeHint}
							</p>
						)}
						{atGym && (
							<>
								<Labeled label={t.settings.bar}>
									<Stepper
										label={t.settings.bar}
										value={gym.barKg}
										step={2.5}
										min={0}
										max={50}
										suffix="kg"
										onChange={(barKg) => setGym({ ...gym, barKg })}
									/>
								</Labeled>
								<fieldset>
									<legend className="mb-2 font-medium text-sm">
										{t.settings.plates}
									</legend>
									<p className="mb-2 text-muted-foreground text-xs">
										{t.settings.platesHelp}
									</p>
									<div className="space-y-2">
										{gym.plates.map((p, i) => (
											<div key={p.kg} className="flex items-center gap-3">
												<span className="tabular w-16 font-semibold">
													{fmt.kg(p.kg)} kg
												</span>
												<div className="flex-1">
													<Stepper
														label={format(t.settings.platePairs, {
															kg: fmt.kg(p.kg),
														})}
														value={p.pairs}
														step={1}
														min={0}
														max={20}
														decimals={0}
														onChange={(pairs) =>
															setGym({
																...gym,
																plates: gym.plates.map((x, j) =>
																	j === i ? { ...x, pairs } : x,
																),
															})
														}
													/>
												</div>
											</div>
										))}
									</div>
								</fieldset>
							</>
						)}
						<Labeled label={t.settings.dumbbellStep}>
							<Stepper
								label={t.settings.dumbbellStep}
								value={gym.dumbbellStepKg}
								step={0.5}
								min={0.5}
								max={10}
								suffix="kg"
								onChange={(v) => setGym({ ...gym, dumbbellStepKg: v })}
							/>
						</Labeled>
						{atGym && (
							<>
								<Labeled label={t.settings.machineStep}>
									<Stepper
										label={t.settings.machineStep}
										value={gym.machineStepKg}
										step={0.5}
										min={0.5}
										max={20}
										suffix="kg"
										onChange={(v) => setGym({ ...gym, machineStepKg: v })}
									/>
								</Labeled>
								<Labeled label={t.settings.cableStep}>
									<Stepper
										label={t.settings.cableStep}
										value={gym.cableStepKg}
										step={0.5}
										min={0.5}
										max={20}
										suffix="kg"
										onChange={(v) => setGym({ ...gym, cableStepKg: v })}
									/>
								</Labeled>
							</>
						)}
						{(["main", "secondary", "accessory"] as const).map((role) => (
							<Labeled
								key={role}
								label={`${t.settings.rest[role]} · ${fmt.clock(gym.rest[role])}`}
							>
								<Stepper
									label={t.settings.rest[role]}
									value={gym.rest[role]}
									step={15}
									min={0}
									max={600}
									decimals={0}
									suffix="s"
									onChange={(v) =>
										setGym({ ...gym, rest: { ...gym.rest, [role]: v } })
									}
								/>
							</Labeled>
						))}
						<Button
							variant="primary"
							className="w-full"
							disabled={!dirty}
							onClick={() => void saveGym()}
						>
							{t.common.save}
						</Button>
					</Section>
				)}

				<Section title={t.settings.notifications}>
					<p className="text-sm">{t.settings.pushExplain}</p>
					{health && <p className="text-sm">{t.settings.pushHealth}</p>}
					{!push.supported ? (
						<p className="text-muted-foreground text-sm">
							{t.settings.pushUnsupported}
						</p>
					) : push.subscribed ? (
						<div className="flex gap-2">
							<Button className="flex-1" onClick={() => void testPush()}>
								{t.settings.pushTest}
							</Button>
							<Button
								variant="danger"
								className="flex-1"
								onClick={() => void push.disable()}
							>
								{t.settings.pushOff}
							</Button>
						</div>
					) : (
						<Button
							variant="primary"
							className="w-full"
							onClick={() => void push.enable()}
						>
							{t.settings.pushOn}
						</Button>
					)}
					{push.permission === "denied" && (
						<p className="text-destructive text-sm">{t.settings.pushDenied}</p>
					)}
				</Section>

				<Section id="sync" title={t.settings.sync}>
					<p className="text-sm">
						{sync.pending === 0 && sync.dead === 0
							? t.settings.syncAllSaved
							: format(t.settings.syncPending, { n: sync.pending })}
					</p>
					{sync.lastOkAt && (
						<p className="text-muted-foreground text-xs">
							{format(t.settings.lastSync, { time: fmt.time(sync.lastOkAt) })}
						</p>
					)}
					{sync.dead > 0 && (
						<div className="space-y-2 rounded-xl bg-muted p-3">
							<p className="text-destructive text-sm">
								{format(t.settings.syncDead, { n: sync.dead })}
							</p>
							<Button className="w-full" onClick={() => void retryDead()}>
								{t.settings.retryFailed}
							</Button>
						</div>
					)}
					<Button
						className="w-full"
						disabled={sync.syncing}
						onClick={() => void flush()}
					>
						<RefreshCw
							className={`size-5 ${sync.syncing ? "animate-spin" : ""}`}
							aria-hidden
						/>
						{t.settings.syncNow}
					</Button>
				</Section>

				<GarminSettings />

				<CoachSettings />

				<Section title={t.settings.data}>
					<p className="text-sm">{t.settings.exportExplain}</p>
					<div className="flex gap-2">
						<a
							href="/api/export"
							download
							className={buttonClass("secondary", "md", "flex-1")}
						>
							<Download className="size-5" aria-hidden />
							JSON
						</a>
						<a
							href="/api/export?format=csv"
							download
							className={buttonClass("secondary", "md", "flex-1")}
						>
							<Download className="size-5" aria-hidden />
							CSV
						</a>
					</div>
				</Section>

				<Section title={t.settings.about}>
					<p className="text-sm">{t.settings.aboutBody}</p>
					<p className="text-muted-foreground text-xs">
						{t.settings.attribution}
					</p>
				</Section>
			</div>
		</>
	);
}

/** Per-user switches that only hide parts of the app (nothing is deleted or re-planned). */
function ShowSettings() {
	const t = useT();
	const ui = useUi();
	const [busy, setBusy] = useState(false);
	async function save(patch: Partial<UiPrefs>) {
		setBusy(true);
		try {
			const saved = await api<UiPrefs>("/api/settings/ui", {
				method: "PUT",
				body: patch,
			});
			await updateBoot((b) => ({ ...b, ui: saved }));
		} catch {
			toast.error(t.common.needsConnection);
		} finally {
			setBusy(false);
		}
	}
	const rows = [
		["running", t.settings.showRunning, t.settings.showRunningHint],
		["gym", t.settings.showGym, t.settings.showGymHint],
	] as const;
	return (
		<Section id="show" title={t.settings.show}>
			{rows.map(([key, label, hint]) => (
				<label
					key={key}
					className="flex min-h-12 items-center justify-between gap-3 text-sm"
				>
					<span>
						<span className="block font-medium">{label}</span>
						<span className="block text-muted-foreground text-xs">{hint}</span>
					</span>
					<input
						type="checkbox"
						className="size-5 shrink-0 accent-primary"
						checked={ui[key]}
						disabled={busy}
						onChange={(e) => void save({ [key]: e.target.checked })}
					/>
				</label>
			))}
		</Section>
	);
}

type LanguageChoice = Locale | "auto";

function GoalSettings() {
	const t = useT();
	const g = t.health.settings;
	const boot = useApp((s) => s.boot);
	const navigate = useNavigate();
	const [busy, setBusy] = useState(false);
	if (!boot) return null;
	const goal = boot.goal ?? "strength";
	const h = boot.health;
	async function run(fn: () => Promise<unknown>) {
		setBusy(true);
		try {
			await fn();
		} finally {
			setBusy(false);
		}
	}
	const urgent = h?.profile.screen.answers
		? URGENT_SCREEN.some((q) => h.profile.screen.answers?.[q])
		: false;
	return (
		<Section id="goal" title={g.title}>
			<p className="font-semibold">{t.health.goal[goal]}</p>
			{h && urgent && (
				<label className="flex min-h-12 items-center gap-3 text-sm">
					<input
						type="checkbox"
						className="size-5 accent-primary"
						checked={h.profile.screen.assessed}
						disabled={busy}
						onChange={(e) =>
							void run(() =>
								saveHealthProfile({
									...h.profile,
									screen: { ...h.profile.screen, assessed: e.target.checked },
								}),
							)
						}
					/>
					{g.assessed}
				</label>
			)}
			{h && (
				<label className="flex min-h-12 items-center justify-between gap-3 text-sm">
					<span>
						<span className="block font-medium">{g.detailed}</span>
						<span className="block text-muted-foreground text-xs">
							{t.health.onboarding.privacy.detailedHint}
						</span>
					</span>
					<input
						type="checkbox"
						className="size-5 accent-primary"
						checked={h.profile.detailed}
						disabled={busy}
						onChange={(e) =>
							void run(() =>
								saveHealthProfile({ ...h.profile, detailed: e.target.checked }),
							)
						}
					/>
				</label>
			)}
			<div className="flex flex-col gap-2">
				{h && (
					<Link
						to="/onboarding"
						search={{ step: 2 }}
						className={buttonClass("secondary", "md", "w-full")}
					>
						{g.editAnswers}
					</Link>
				)}
				{h && <p className="text-muted-foreground text-xs">{g.startHint}</p>}
				{goal === "health" ? (
					<Button
						variant="ghost"
						disabled={busy}
						onClick={() =>
							void run(async () => {
								await api("/api/goal", {
									method: "PUT",
									body: { goal: "strength" },
								});
								await refresh();
							})
						}
					>
						{g.switchToStrength}
					</Button>
				) : (
					<Button
						variant="ghost"
						onClick={() => void navigate({ to: "/onboarding" })}
					>
						{g.switchToHealth}
					</Button>
				)}
				<p className="text-muted-foreground text-xs">{g.switchNote}</p>
			</div>
		</Section>
	);
}

function AccountSettings() {
	const t = useT();
	const a = t.account;
	const user = useApp((s) => s.user);
	const [lang, setLang] = useState<LanguageChoice>(user?.locale ?? "auto");
	useEffect(() => setLang(user?.locale ?? "auto"), [user?.locale]);
	const [changing, setChanging] = useState(false);
	const [signingOut, setSigningOut] = useState(false);

	async function chooseLanguage(next: LanguageChoice) {
		const previous = lang;
		setLang(next);
		try {
			await setLanguage(next === "auto" ? null : next);
		} catch {
			setLang(previous);
			toast.error(a.errors.language);
		}
	}

	async function signOut() {
		setSigningOut(true);
		try {
			await logout();
		} finally {
			setSigningOut(false);
		}
	}

	return (
		<Section title={a.title}>
			{user && (
				<p className="text-sm">
					{format(a.signedInAs, { name: user.displayName || user.username })}
				</p>
			)}
			<div>
				<Segmented<LanguageChoice>
					label={a.language}
					value={lang}
					onChange={chooseLanguage}
					options={[
						{ value: "auto", label: a.languageAuto },
						{ value: "en", label: "English" },
						{ value: "sv", label: "Svenska" },
					]}
				/>
				<p className="mt-1.5 px-1 text-muted-foreground text-xs">
					{a.languageHelp}
				</p>
			</div>
			{changing ? (
				<PasswordForm
					username={user?.username ?? ""}
					onDone={() => setChanging(false)}
				/>
			) : (
				<Button className="w-full" onClick={() => setChanging(true)}>
					{a.changePassword}
				</Button>
			)}
			<div>
				<Button
					variant="danger"
					className="w-full"
					disabled={signingOut}
					onClick={signOut}
				>
					{a.signOut}
				</Button>
				<p className="mt-1.5 px-1 text-muted-foreground text-xs">
					{a.signOutHelp}
				</p>
			</div>
		</Section>
	);
}

function PasswordForm({
	username,
	onDone,
}: {
	username: string;
	onDone: () => void;
}) {
	const a = useT().account;
	const [current, setCurrent] = useState("");
	const [next, setNext] = useState("");
	const [confirm, setConfirm] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		if (next !== confirm) return setError(a.errors.mismatch);
		setBusy(true);
		setError(null);
		try {
			await api("/api/auth/password", { body: { current, next } });
			toast.success(a.passwordChanged);
			onDone();
		} catch (err) {
			const code = err instanceof ApiError ? err.message : "offline";
			setError(
				a.errors[code as keyof typeof a.errors] ??
					(err instanceof ApiError ? a.errors.failed : a.errors.offline),
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<form onSubmit={submit} className="space-y-3">
			{/* Lets password managers file the new password under the right account. */}
			<input
				type="text"
				name="username"
				autoComplete="username"
				value={username}
				readOnly
				hidden
			/>
			<Field label={a.currentPassword}>
				<input
					type="password"
					autoComplete="current-password"
					required
					value={current}
					onChange={(e) => setCurrent(e.target.value)}
					className={inputClass}
				/>
			</Field>
			<Field label={a.newPassword} hint={a.passwordRules}>
				<input
					type="password"
					autoComplete="new-password"
					required
					minLength={10}
					maxLength={200}
					value={next}
					onChange={(e) => setNext(e.target.value)}
					className={inputClass}
				/>
			</Field>
			<Field label={a.confirmPassword}>
				<input
					type="password"
					autoComplete="new-password"
					required
					value={confirm}
					onChange={(e) => setConfirm(e.target.value)}
					className={inputClass}
				/>
			</Field>
			{error && (
				<p role="alert" className="text-destructive text-sm">
					{error}
				</p>
			)}
			<div className="flex gap-2">
				<Button className="flex-1" onClick={onDone}>
					{a.cancel}
				</Button>
				<Button
					type="submit"
					variant="primary"
					className="flex-1"
					disabled={busy}
				>
					{a.savePassword}
				</Button>
			</div>
		</form>
	);
}

function Labeled({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div>
			<p className="mb-1.5 font-medium text-sm">{label}</p>
			{children}
		</div>
	);
}

function CoachSettings() {
	const t = useT();
	const { data, reload } = useFetch<CoachStatus>("/api/coach");
	const flags = useApp((s) => s.boot?.engine.painFlags ?? NONE);
	const [cap, setCap] = useState<number | null>(null);
	useEffect(() => {
		if (data) setCap(data.settings.monthlyCapUsd);
	}, [data]);

	async function save(patch: Partial<CoachStatus["settings"]>) {
		try {
			await api("/api/coach/settings", { method: "PUT", body: patch });
			reload();
			toast.success(t.settings.saved);
		} catch {
			toast.error(t.common.needsConnection);
		}
	}
	async function clearFlag(id: string) {
		try {
			await api(`/api/pain-flags/${id}/clear`, { body: {} });
			await refresh();
		} catch {
			toast.error(t.common.needsConnection);
		}
	}
	const usd = (n: number) => `$${n.toFixed(2)}`;
	return (
		<Section id="coach" title={t.settings.coach}>
			<Link
				to="/adapt"
				className="flex min-h-11 items-center gap-1 font-semibold text-primary-ink text-sm"
			>
				{t.adapt.title}
				<ChevronRight className="size-4" aria-hidden />
			</Link>
			{data?.keyMissing && !data.fixtures && (
				<p className="text-muted-foreground text-sm">
					{t.settings.coachKeyMissing}
				</p>
			)}
			{data && cap != null && (
				<>
					<Labeled label={t.settings.coachCap}>
						<Stepper
							label={t.settings.coachCap}
							value={cap}
							step={1}
							min={0}
							max={100}
							suffix="$"
							decimals={0}
							onChange={setCap}
						/>
						<p className="mt-1 text-muted-foreground text-xs">
							{t.settings.coachCapHelp}
						</p>
					</Labeled>
					{cap !== data.settings.monthlyCapUsd && (
						<Button
							variant="primary"
							className="w-full"
							onClick={() => void save({ monthlyCapUsd: cap })}
						>
							{t.common.save}
						</Button>
					)}
					<p className="text-sm tabular">
						{format(t.settings.coachSpend, {
							cost: usd(data.spend.costUsd),
							cap: usd(data.spend.capUsd),
							calls: data.spend.calls,
							tokens: fmt.int(
								data.spend.promptTokens + data.spend.completionTokens,
							),
						})}
					</p>
					<label className="flex min-h-12 items-center gap-3">
						<input
							type="checkbox"
							className="size-5 accent-[var(--primary)]"
							checked={data.settings.weeklyReviewAuto}
							onChange={(e) =>
								void save({ weeklyReviewAuto: e.target.checked })
							}
						/>
						<span>
							<span className="block font-medium text-sm">
								{t.settings.coachWeekly}
							</span>
							<span className="block text-muted-foreground text-xs">
								{t.settings.coachWeeklyHelp}
							</span>
						</span>
					</label>
				</>
			)}
			<div>
				<p className="font-medium text-sm">{t.settings.painFlags}</p>
				<p className="mb-2 text-muted-foreground text-xs">
					{t.settings.painFlagsHelp}
				</p>
				{flags.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						{t.settings.painFlagsNone}
					</p>
				) : (
					<ul className="divide-y">
						{flags.map((f) => (
							<li key={f.id} className="flex min-h-12 items-center gap-2">
								<span
									className={
										f.level === "red"
											? "size-2.5 rounded-full bg-destructive"
											: "size-2.5 rounded-full bg-primary"
									}
									aria-hidden
								/>
								<span className="flex-1 text-sm capitalize">
									{f.region.replace("_", " ")}{" "}
									<span className="text-muted-foreground text-xs normal-case">
										{format(t.settings.painFlagUntil, {
											date: fmt.date(f.expiresAt),
										})}
									</span>
								</span>
								<Button size="sm" onClick={() => void clearFlag(f.id)}>
									{t.settings.clear}
								</Button>
							</li>
						))}
					</ul>
				)}
			</div>
		</Section>
	);
}

const metricText = (kind: string, v: number) =>
	kind === "sleep_seconds"
		? `${Math.floor(v / 3600)} h ${String(Math.round((v % 3600) / 60)).padStart(2, "0")} min`
		: kind === "resting_hr"
			? `${Math.round(v)} bpm`
			: kind === "hrv"
				? `${Math.round(v)} ms`
				: fmt.kg(Math.round(v * 10) / 10);

function GarminSettings() {
	const t = useT();
	const g = t.run.garmin;
	const { data, reload } = useFetch<GarminDto>("/api/garmin");
	const [busy, setBusy] = useState(false);
	if (!data) return null;
	const s = data.status;
	async function sync() {
		setBusy(true);
		try {
			await api("/api/garmin/sync", { body: {} });
			toast.success(g.synced);
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : t.common.needsConnection);
		} finally {
			setBusy(false);
			reload();
		}
	}
	const metrics = data.health.filter((h) => h.latest);
	return (
		<Section id="garmin" title={g.title}>
			{s.configured ? (
				<div className="space-y-1 text-sm">
					<p className="font-medium">{g.configured}</p>
					{!s.verified && (
						<p className="text-muted-foreground text-xs">{g.unverified}</p>
					)}
					<p className="text-muted-foreground">
						{s.lastSuccessAt
							? format(g.lastSync, {
									when: `${fmt.date(s.lastSuccessAt)} ${fmt.time(s.lastSuccessAt)}`,
								})
							: g.never}
						{" · "}
						{format(g.counts, { a: s.activities, m: s.metrics })}
					</p>
					{s.lastError && (
						<p className="text-destructive text-xs">
							{format(g.lastError, { error: s.lastError })}
						</p>
					)}
				</div>
			) : (
				<div className="space-y-1 text-sm">
					<p>{g.notConfigured}</p>
					<p className="text-muted-foreground text-xs">
						<Link to="/run" className="text-primary-ink underline">
							{g.upload}
						</Link>
					</p>
				</div>
			)}
			{s.configured && (
				<Button className="w-full" disabled={busy} onClick={sync}>
					<RefreshCw
						className={busy ? "size-5 animate-spin" : "size-5"}
						aria-hidden
					/>
					{g.sync}
				</Button>
			)}
			{metrics.length > 0 && (
				<div>
					<p className="mb-1.5 font-medium text-sm">{g.health}</p>
					<dl className="grid grid-cols-2 gap-2">
						{metrics.map((h) => (
							<div key={h.kind} className="rounded-xl bg-muted px-3 py-2">
								<dt className="text-muted-foreground text-xs">
									{g.kind[h.kind] ?? h.kind}
								</dt>
								<dd className="tabular font-semibold">
									{h.latest ? metricText(h.kind, h.latest.value) : "–"}
								</dd>
							</div>
						))}
					</dl>
				</div>
			)}
			{(s.activities > 0 || metrics.length > 0) && (
				<p className="text-muted-foreground text-xs">{g.attribution}</p>
			)}
		</Section>
	);
}
