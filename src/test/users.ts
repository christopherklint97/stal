// Test helpers for accounts: make users, run code as one, call the API as one.
import { randomUUID } from "node:crypto";
import { db } from "#/db/index.ts";
import { users } from "#/db/schema/index.ts";
import { cookieName, createSession } from "#/server/auth.ts";
import { type RequestUser, runAs, toRequestUser } from "#/server/context.ts";

/** A stored user. The password hash is a placeholder: sign in with `cookieFor`, not a password. */
export function createTestUser(
	username = `u${randomUUID().slice(0, 8)}`,
	role: "owner" | "member" = "member",
	locale: "en" | "sv" | null = null,
): RequestUser {
	const now = Date.now();
	const row = {
		id: randomUUID(),
		username,
		displayName: "",
		passwordHash: "scrypt$placeholder$placeholder",
		role,
		locale,
		createdAt: now,
		updatedAt: now,
	};
	db.insert(users).values(row).run();
	return toRequestUser({ ...row, passwordChangedAt: null });
}

export const asUser = <T>(user: RequestUser, fn: () => T): T => runAs(user, fn);

/** A Cookie header for a fresh login session of `user`. */
export function cookieFor(user: RequestUser): string {
	return `${cookieName()}=${createSession(user.id, "test")}`;
}

export const ORIGIN = new URL(process.env.PUBLIC_URL as string).origin;

/** Headers a same-origin browser request of `user` would carry. */
export function headersFor(
	user: RequestUser | null,
	extra: Record<string, string> = {},
): Record<string, string> {
	return {
		origin: ORIGIN,
		"sec-fetch-site": "same-origin",
		...(user ? { cookie: cookieFor(user) } : {}),
		...extra,
	};
}
