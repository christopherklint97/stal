import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { db } from "./db/index.ts";
import { archivedAsset } from "./server/asset-archive.ts";
import { gate } from "./server/auth.ts";
import { runAs } from "./server/context.ts";
import { ensureExercises } from "./server/exercise-seed.ts";
import { startJobs } from "./server/jobs.ts";
import { handleLogin } from "./server/login.ts";
import { rearmTimers } from "./server/rest-timers.ts";
import { cspNonce, withDocumentCsp } from "./server/security-headers.ts";
import "./server/jobs/index.ts";

await ensureExercises(db);
rearmTimers();
startJobs();

function withHeaders(response: Response, extra: string | null): Response {
	if (!extra) return response;
	try {
		response.headers.append("set-cookie", extra);
		return response;
	} catch {
		const copy = new Response(response.body, response);
		copy.headers.append("set-cookie", extra);
		return copy;
	}
}

export default createServerEntry({
	async fetch(request) {
		const g = gate(request);
		if (g.kind === "deny") return g.response;
		const { pathname } = new URL(request.url);
		if (pathname === "/login") return handleLogin(request);
		// Nitro has already served every /assets file of the running build: this one is
		// from another build, or does not exist.
		if (pathname.startsWith("/assets/")) return archivedAsset(pathname);
		// The router puts this nonce on its inline scripts (src/router.tsx); the page's CSP
		// allows only those.
		const nonce = cspNonce();
		const render = () => handler.fetch(request, { context: { nonce } });
		if (g.kind === "public") return withDocumentCsp(await render(), nonce);
		const { user, refresh } = g.auth;
		return withHeaders(
			withDocumentCsp(await runAs(user, render), nonce),
			refresh,
		);
	},
});
