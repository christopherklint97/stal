import { type ErrorComponentProps, Link } from "@tanstack/react-router";
import { useT } from "#/i18n/index.ts";
import { buttonClass } from "./ui.tsx";

export function RouteError({ error }: ErrorComponentProps) {
	const t = useT();
	return (
		<div className="p-6 text-center">
			<h1 className="font-bold text-xl">{t.common.errorTitle}</h1>
			<p className="mt-2 text-muted-foreground text-sm">
				{error instanceof Error ? error.message : String(error)}
			</p>
			<Link to="/" className={buttonClass("secondary", "md", "mt-6")}>
				{t.common.backToToday}
			</Link>
		</div>
	);
}

export function NotFound() {
	const t = useT();
	return (
		<div className="p-6 text-center">
			<h1 className="font-bold text-xl">{t.common.notFound}</h1>
			<Link to="/" className={buttonClass("secondary", "md", "mt-6")}>
				{t.common.backToToday}
			</Link>
		</div>
	);
}
