// Who the current request (or background job) acts for. The auth gate resolves the session to a
// user and runs the API handler inside `runAs`; every server module reads the user from here and
// scopes its queries with `mine()` / `owned()`. There is no other way to learn "who": no user
// ids in URLs or bodies are trusted. Code that runs outside a request (jobs, timers) must wrap
// its work in `runAs` for each user, and `uid()` throws if it forgets.
import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { db } from "#/db/index.ts";
import { users } from "#/db/schema/index.ts";
import { isLocale, type Locale, setLocaleResolver } from "#/i18n/locale.ts";

export type Role = "owner" | "member";

export type RequestUser = {
	id: string;
	username: string;
	displayName: string;
	role: Role;
	/** The user's language, or the browser's when they haven't picked one. */
	locale: Locale;
	/** The login session the request came with (null for jobs). */
	sessionId: string | null;
};

const store = new AsyncLocalStorage<RequestUser>();

// Engine and coach text follows the user's language.
setLocaleResolver(() => store.getStore()?.locale ?? "en");

export function runAs<T>(user: RequestUser, fn: () => T): T {
	return store.run(user, fn);
}

export function currentUser(): RequestUser {
	const user = store.getStore();
	if (!user) throw new Error("no user in this context (wrap it in runAs)");
	return user;
}

/** The current user's id. */
export const uid = (): string => currentUser().id;

/** `user_id = <current user>` for any table with a `userId` column. */
export function mine(table: { userId: SQLiteColumn }): SQL {
	return eq(table.userId, uid());
}

/** `id = <id> AND user_id = <current user>`. */
export function owned(
	table: { id: SQLiteColumn; userId: SQLiteColumn },
	id: string,
): SQL {
	return and(eq(table.id, id), mine(table)) as SQL;
}

/** `mine(table) AND ...conds`. */
export function mineAnd(
	table: { userId: SQLiteColumn },
	...conds: (SQL | undefined)[]
): SQL {
	return and(mine(table), ...conds) as SQL;
}

type UserRow = typeof users.$inferSelect;

export function toRequestUser(
	row: UserRow,
	fallbackLocale: Locale = "en",
	sessionId: string | null = null,
): RequestUser {
	return {
		id: row.id,
		username: row.username,
		displayName: row.displayName,
		role: row.role === "owner" ? "owner" : "member",
		locale: isLocale(row.locale) ? row.locale : fallbackLocale,
		sessionId,
	};
}

/** For jobs: run `fn` as a stored user (by id). Returns undefined if the user is gone. */
export function runAsUserId<T>(id: string, fn: () => T): T | undefined {
	const row = db.select().from(users).where(eq(users.id, id)).get();
	if (!row) return undefined;
	return runAs(toRequestUser(row), fn);
}

/** Every account, for jobs that run per user. */
export function allUserIds(): string[] {
	return db
		.select({ id: users.id })
		.from(users)
		.all()
		.map((u) => u.id);
}

/** The owner account (the Garmin key in the environment belongs to it). */
export function ownerUserId(): string | null {
	return (
		db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.role, "owner"))
			.orderBy(users.createdAt)
			.get()?.id ?? null
	);
}
