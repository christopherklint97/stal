import { Link } from "@tanstack/react-router";
import { AlertTriangle, CloudOff, RefreshCw } from "lucide-react";
import { format, useT } from "#/i18n/index.ts";
import { useApp } from "#/lib/app-store.ts";

/** Quiet when everything is saved; says so when writes are waiting or were refused. */
export function SyncStatus() {
	const t = useT();
	const sync = useApp((s) => s.sync);
	if (sync.dead > 0)
		return (
			<Link
				to="/settings"
				hash="sync"
				className="flex items-center gap-1.5 font-medium text-destructive text-xs"
			>
				<AlertTriangle className="size-3.5" aria-hidden />
				{format(t.sync.dead, { n: sync.dead })}
			</Link>
		);
	if (sync.pending === 0) return null;
	const offline = sync.error === "offline";
	const Icon = offline ? CloudOff : RefreshCw;
	return (
		<span
			role="status"
			className="flex items-center gap-1.5 text-muted-foreground text-xs"
		>
			<Icon
				className={`size-3.5 ${sync.syncing ? "animate-spin" : ""}`}
				aria-hidden
			/>
			{format(
				offline
					? t.sync.offlinePending
					: sync.error === "auth"
						? t.sync.authError
						: t.sync.pending,
				{ n: sync.pending },
			)}
		</span>
	);
}
