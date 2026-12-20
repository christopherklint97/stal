// Background jobs (src/server/jobs.ts). Each is idempotent; state lives in the database.
import { chmodSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { lt } from "drizzle-orm";
import { db, sqlite } from "#/db/index.ts";
import { restTimers } from "#/db/schema/index.ts";
import { syncAssetArchive } from "../asset-archive.ts";
import { maybeScheduledReview } from "../coach/review.ts";
import { allUserIds, ownerUserId, runAsUserId } from "../context.ts";
import { env, isProd } from "../env.ts";
import { registerJob } from "../jobs.ts";
import { pushReminders } from "../reminders.ts";
import { garminDue, syncGarmin } from "../run/garmin.ts";

const KEEP_BACKUPS = 14;

/** A consistent daily SQLite snapshot (VACUUM INTO) in DATA_DIR/backups; keeps 14. */
export function backupDatabase(now = new Date()): string | null {
	if (env.DATABASE_URL === ":memory:") return null;
	const dir = join(env.DATA_DIR, "backups");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	const file = join(dir, `stal-${now.toISOString().slice(0, 10)}.db`);
	const existing = readdirSync(dir).filter((f) =>
		/^stal-\d{4}-\d{2}-\d{2}\.db$/.test(f),
	);
	if (existing.includes(file.split("/").pop() as string)) return null;
	sqlite.run("VACUUM INTO ?", [file]);
	chmodSync(file, 0o600);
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

// Weekly review on Sunday evening, per user, for those who turned it on in Settings
// (src/server/coach/review.ts). One user's failure doesn't stop the others.
registerJob({
	name: "weekly-review",
	everyMs: 60 * 60_000,
	run: async () => {
		for (const id of allUserIds()) {
			try {
				await runAsUserId(id, () => maybeScheduledReview());
			} catch (err) {
				console.error("[weekly-review] a user's review failed:", err);
			}
		}
	},
});

// Garmin pull (official Personal API): nightly, never more than hourly; off without a key. The
// key is the owner's, so the sync runs as the owner and imports into the owner's account.
registerJob({
	name: "garmin-sync",
	everyMs: 15 * 60_000,
	run: async () => {
		const owner = ownerUserId();
		if (!owner) return;
		await runAsUserId(owner, async () => {
			if (garminDue()) await syncGarmin();
		});
	},
});

// Health & energy reminders as web push (src/server/reminders.ts): each new occurrence once, in
// the day her time, to the devices she subscribed. Today shows them either way.
registerJob({
	name: "health-reminders",
	everyMs: 60 * 60_000,
	run: async () => {
		for (const id of allUserIds()) {
			try {
				await runAsUserId(id, () => pushReminders());
			} catch (err) {
				console.error("[health-reminders] a user's push failed:", err);
			}
		}
	},
});
