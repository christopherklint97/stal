// Background jobs (src/server/jobs.ts). Each is idempotent; state lives in the database.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { lt } from "drizzle-orm";
import { db, sqlite } from "#/db/index.ts";
import { restTimers } from "#/db/schema/index.ts";
import { syncAssetArchive } from "../asset-archive.ts";
import { maybeScheduledReview } from "../coach/review.ts";
import { env, isProd } from "../env.ts";
import { registerJob } from "../jobs.ts";
import { garminDue, syncGarmin } from "../run/garmin.ts";

const KEEP_BACKUPS = 14;

/** A consistent daily SQLite snapshot (VACUUM INTO) in DATA_DIR/backups; keeps 14. */
export function backupDatabase(now = new Date()): string | null {
	if (env.DATABASE_URL === ":memory:") return null;
	const dir = join(env.DATA_DIR, "backups");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `stal-${now.toISOString().slice(0, 10)}.db`);
	const existing = readdirSync(dir).filter((f) =>
		/^stal-\d{4}-\d{2}-\d{2}\.db$/.test(f),
	);
	if (existing.includes(file.split("/").pop() as string)) return null;
	sqlite.run("VACUUM INTO ?", [file]);
	for (const old of [...existing, file.split("/").pop() as string]
		.sort()
		.slice(0, -KEEP_BACKUPS))
		rmSync(join(dir, old), { force: true });
	return file;
}

registerJob({
	name: "backup",
	everyMs: 60 * 60_000,
	run: () => void backupDatabase(),
});

registerJob({
	name: "rest-timer-prune",
	everyMs: 6 * 60 * 60_000,
	run: () => {
		db.delete(restTimers)
			.where(lt(restTimers.endsAt, Date.now() - 86_400_000))
			.run();
	},
});

// Keeps old builds' hashed files for a while after a deploy (open pages still ask for them).
registerJob({
	name: "asset-archive",
	everyMs: 6 * 60 * 60_000,
	run: () => (isProd ? syncAssetArchive() : undefined),
});

// Weekly review on Sunday evening, when enabled in Settings (src/server/coach/review.ts).
registerJob({
	name: "weekly-review",
	everyMs: 60 * 60_000,
	run: async () => {
		await maybeScheduledReview();
	},
});

// Garmin pull (official Personal API): nightly, never more than hourly; off without a key.
registerJob({
	name: "garmin-sync",
	everyMs: 15 * 60_000,
	run: async () => {
		if (garminDue()) await syncGarmin();
	},
});
