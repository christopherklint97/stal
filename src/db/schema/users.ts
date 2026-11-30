// Accounts and login sessions. There is no sign-up: accounts are created on the server with
// scripts/user.ts. Every personal table carries `user_id` (see `userId()` below); the server
// scopes each query by the signed-in user in one place (src/server/context.ts).
import {
	index,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { bool, createdAt, json, ms, updatedAt } from "./helpers.ts";

export const users = sqliteTable(
	"users",
	{
		id: text("id").primaryKey(),
		/** Lower-case login name. */
		username: text("username").notNull(),
		displayName: text("display_name").notNull().default(""),
		/** `scrypt$<salt>$<key>`; null = no usable password (login impossible until set). */
		passwordHash: text("password_hash"),
		/** owner (administers the server) | member */
		role: text("role").notNull().default("member"),
		/** en | sv; null = follow the browser. */
		locale: text("locale"),
		passwordChangedAt: ms("password_changed_at"),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [uniqueIndex("users_username_unique").on(t.username)],
);

/**
 * Server-side login sessions. The cookie holds a random token; only its SHA-256 is stored, so
 * a copy of the database can't be used to sign in. Deleting a row revokes the session.
 */
export const authSessions = sqliteTable(
	"auth_session",
	{
		/** SHA-256 (hex) of the cookie token. */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: createdAt(),
		lastUsedAt: ms("last_used_at").notNull(),
		expiresAt: ms("expires_at").notNull(),
		userAgent: text("user_agent"),
	},
	(t) => [index("auth_session_user_idx").on(t.userId)],
);

/**
 * `user_id` on a personal table. The column is NOT NULL in the app's types; in SQLite it was
 * added nullable (ALTER TABLE can't add a NOT NULL column to a table with rows) and backfilled,
 * see drizzle/0003_multi_user.sql. Inserts without a user don't type-check.
 */
export const userId = () =>
	text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" });

/** Per-user settings (gym, coach cap, ...); `app_setting` keeps the global ones. */
export const userSettings = sqliteTable(
	"user_setting",
	{
		userId: userId(),
		key: text("key").notNull(),
		value: json<unknown>("value").notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** Per-user view of the shared exercise library: hiding a seeded exercise hides it for one user. */
export const userExercisePrefs = sqliteTable(
	"user_exercise_pref",
	{
		userId: userId(),
		exerciseId: text("exercise_id").notNull(),
		hidden: bool("hidden").notNull().default(false),
	},
	(t) => [primaryKey({ columns: [t.userId, t.exerciseId] })],
);

/**
 * Addresses a user has signed in from, so a lockout of their username (someone guessing it
 * from elsewhere) doesn't lock them out at home. Only SHA-256(user id + address) is stored;
 * rows unused for 90 days are dropped.
 */
export const loginKnownIps = sqliteTable(
	"login_known_ip",
	{
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		ipHash: text("ip_hash").notNull(),
		lastSeenAt: ms("last_seen_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.ipHash] })],
);
