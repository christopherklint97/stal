import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { createdAt, json, ms } from "./helpers.ts";
import { userId } from "./users.ts";

export const appSettings = sqliteTable("app_setting", {
	key: text("key").primaryKey(),
	value: json<unknown>("value").notNull(),
});

export const pushSubscriptions = sqliteTable(
	"push_subscription",
	{
		userId: userId(),
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		endpoint: text("endpoint").notNull().unique(),
		p256dh: text("p256dh").notNull(),
		auth: text("auth").notNull(),
		userAgent: text("user_agent"),
		createdAt: createdAt(),
		lastOkAt: ms("last_ok_at"),
	},
	(t) => [index("push_subscription_user_idx").on(t.userId)],
);

/** Rest timers the server backs up with a web push at `endsAt` (survives restarts). */
export const restTimers = sqliteTable(
	"rest_timer",
	{
		userId: userId(),
		id: text("id").primaryKey(),
		endsAt: integer("ends_at").notNull(),
		label: text("label").notNull().default(""),
		sessionId: text("session_id"),
		createdAt: createdAt(),
		sentAt: ms("sent_at"),
		cancelledAt: ms("cancelled_at"),
	},
	(t) => [index("rest_timer_user_idx").on(t.userId)],
);
