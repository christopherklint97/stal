import {
	createRootRoute,
	HeadContent,
	Outlet,
	Scripts,
	useRouter,
} from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { Toaster } from "sonner";
import { AppShell } from "#/components/app-shell.tsx";
import { PwaProvider } from "#/components/pwa.tsx";
import { themeBootScript } from "#/hooks/use-theme.ts";
import { init } from "#/lib/app-store.ts";
import { staleAssetRecoveryScript } from "#/lib/pwa-cache.ts";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{
				name: "viewport",
				content: "width=device-width, initial-scale=1, viewport-fit=cover",
			},
			{ name: "theme-color", content: "#121417" },
			{ name: "mobile-web-app-capable", content: "yes" },
			{ name: "apple-mobile-web-app-capable", content: "yes" },
			{
				name: "apple-mobile-web-app-status-bar-style",
				content: "black-translucent",
			},
			{ name: "apple-mobile-web-app-title", content: "Stål" },
			{ name: "robots", content: "noindex" },
			{ title: "Stål" },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "manifest", href: "/manifest.webmanifest" },
			{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
			{
				rel: "apple-touch-icon",
				sizes: "180x180",
				href: "/apple-touch-icon.png",
			},
		],
	}),
	shellComponent: RootDocument,
	component: RootComponent,
});

function RootComponent() {
	useEffect(() => {
		void init();
	}, []);
	return (
		<PwaProvider>
			<AppShell>
				<Outlet />
			</AppShell>
			<Toaster position="top-center" theme="system" richColors closeButton />
		</PwaProvider>
	);
}

function RootDocument({ children }: { children: ReactNode }) {
	// The page's CSP allows only inline scripts with this nonce (set on the server).
	const nonce = useRouter().options.ssr?.nonce;
	return (
		<html lang="en" className="dark" suppressHydrationWarning>
			<head>
				<script
					nonce={nonce}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: static stale-asset recovery script
					dangerouslySetInnerHTML={{ __html: staleAssetRecoveryScript }}
				/>
				<HeadContent />
				<script
					nonce={nonce}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: static theme boot script
					dangerouslySetInnerHTML={{ __html: themeBootScript }}
				/>
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	);
}
