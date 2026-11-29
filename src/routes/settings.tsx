import { createFileRoute } from "@tanstack/react-router";
import { Download, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { usePwa } from "#/components/pwa.tsx";
import {
	Button,
	buttonClass,
	Card,
	PageHeader,
	Segmented,
	Stepper,
} from "#/components/ui.tsx";
import type { GymSettings } from "#/engine/settings.ts";
import { type ThemePref, useTheme } from "#/hooks/use-theme.ts";
import { fmt, format, useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import { flush, retryDead, updateBoot, useApp } from "#/lib/app-store.ts";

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

				{gym && (
					<Section title={t.settings.gym}>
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
