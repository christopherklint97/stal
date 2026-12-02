import { Link, useRouterState } from "@tanstack/react-router";
import {
	CalendarDays,
	Footprints,
	History,
	ListChecks,
	MessageCircle,
	Settings,
} from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "#/i18n/index.ts";
import { useApp } from "#/lib/app-store.ts";
import { useUi } from "#/lib/hooks.ts";
import { cn } from "#/lib/utils.ts";
import { PrAlertBanner } from "./pr-alert.tsx";
import { RestTimerBar } from "./rest-timer.tsx";

export function AppShell({ children }: { children: ReactNode }) {
	const t = useT();
	const path = useRouterState({ select: (s) => s.location.pathname });
	const hasTimer = useApp((s) => Boolean(s.timer));
	const ui = useUi();
	const all = [
		{
			to: "/",
			label: t.nav.today,
			icon: CalendarDays,
			match: (p: string) =>
				p === "/" ||
				p.startsWith("/workout") ||
				p.startsWith("/programme") ||
				p.startsWith("/adapt"),
		},
		{
			to: "/routines",
			label: t.nav.routines,
			icon: ListChecks,
			match: (p: string) => p.startsWith("/routines"),
		},
		{
			to: "/history",
			label: t.nav.history,
			icon: History,
			match: (p: string) =>
				p.startsWith("/history") || p.startsWith("/exercises"),
		},
		{
			to: "/run",
			label: t.nav.run,
			icon: Footprints,
			match: (p: string) => p.startsWith("/run"),
		},
		{
			to: "/coach",
			label: t.nav.coach,
			icon: MessageCircle,
			match: (p: string) => p.startsWith("/coach"),
		},
		{
			to: "/settings",
			label: t.nav.settings,
			icon: Settings,
			match: (p: string) => p.startsWith("/settings"),
		},
	] as const;
	// "Show running" off hides the tab only; the run pages and data stay.
	const tabs = all.filter((tab) => tab.to !== "/run" || ui.running);
	return (
		<div className="pt-safe mx-auto min-h-dvh max-w-lg">
			<PrAlertBanner />
			<main className={cn(hasTimer ? "pb-48" : "pb-28")}>{children}</main>
			<div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 mx-auto max-w-lg">
				<div className="pointer-events-auto">
					<RestTimerBar />
				</div>
				<nav
					aria-label={t.nav.label}
					className="pb-safe pointer-events-auto border-t bg-card/95 backdrop-blur"
				>
					<ul
						className={cn(
							"grid",
							tabs.length === 6 ? "grid-cols-6" : "grid-cols-5",
						)}
					>
						{tabs.map((tab) => {
							const active = tab.match(path);
							const Icon = tab.icon;
							return (
								<li key={tab.to}>
									<Link
										to={tab.to}
										aria-current={active ? "page" : undefined}
										className={cn(
											"flex min-h-16 flex-col items-center justify-center gap-1 font-medium text-[11px]",
											active ? "text-primary-ink" : "text-muted-foreground",
										)}
									>
										<Icon className="size-6" aria-hidden />
										{tab.label}
									</Link>
								</li>
							);
						})}
					</ul>
				</nav>
			</div>
		</div>
	);
}
