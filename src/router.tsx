import { createRouter } from "@tanstack/react-router";
import { getGlobalStartContext } from "@tanstack/react-start";
import { NotFound, RouteError } from "./components/boundaries.tsx";
import { routeTree } from "./routeTree.gen.ts";

/** On the server: the page's CSP nonce, passed in by src/server.ts. In the browser: none. */
function cspNonce(): string | undefined {
	try {
		const context = getGlobalStartContext() as { nonce?: unknown } | undefined;
		const nonce = context?.nonce;
		return typeof nonce === "string" ? nonce : undefined;
	} catch {
		return undefined;
	}
}

export function getRouter() {
	return createRouter({
		routeTree,
		ssr: { nonce: cspNonce() },
		scrollRestoration: true,
		defaultPreload: "intent",
		defaultErrorComponent: RouteError,
		defaultNotFoundComponent: NotFound,
	});
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
