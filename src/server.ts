import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { db } from "./db/index.ts";
import { archivedAsset } from "./server/asset-archive.ts";
import { gate } from "./server/auth.ts";
import { env, isProd } from "./server/env.ts";
import { ensureExercises } from "./server/exercise-seed.ts";
import { startJobs } from "./server/jobs.ts";
import { rearmTimers } from "./server/rest-timers.ts";
import { startSocketProxy } from "./server/socket-proxy.ts";
import "./server/jobs/index.ts";

await ensureExercises(db);
rearmTimers();
startJobs();
if (env.AUTH_TRANSPORT === "socket")
	startSocketProxy(
		env.AUTH_SOCKET_PATH,
		Number(process.env.PORT ?? (isProd ? 3000 : 3290)),
	);

export default createServerEntry({
	fetch(request) {
		const denied = gate(request);
		if (denied) return denied;
		// Nitro has already served every /assets file of the running build: this one is
		// from another build, or does not exist.
		const { pathname } = new URL(request.url);
		if (pathname.startsWith("/assets/")) return archivedAsset(pathname);
		return handler.fetch(request);
	},
});
