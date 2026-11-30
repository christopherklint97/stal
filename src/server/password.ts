// scrypt password hashes: `scrypt$<salt b64>$<key b64>` (N=2^15, r=8, p=1, 64-byte key).
// Only node:crypto, so scripts/user.ts can use it inside the container without the app.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

const HASH_PREFIX = "scrypt$";
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;

function scrypt(password: string, salt: Buffer, keylen: number) {
	return new Promise<Buffer>((resolve, reject) =>
		scryptCb(password.normalize("NFKC"), salt, keylen, SCRYPT, (err, key) =>
			err ? reject(err) : resolve(key),
		),
	);
}

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await scrypt(password, salt, 64);
	return `${HASH_PREFIX}${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(
	password: string,
	hash: string | null | undefined,
): Promise<boolean> {
	const usable = typeof hash === "string" && hash.startsWith(HASH_PREFIX);
	const [saltB64 = "", keyB64 = "", extra] = (usable ? hash : DUMMY_HASH)
		.slice(HASH_PREFIX.length)
		.split("$");
	const salt = Buffer.from(saltB64, "base64");
	const expected = Buffer.from(keyB64, "base64");
	const valid =
		usable && extra === undefined && salt.length >= 8 && expected.length >= 16;
	// Always one scrypt run of the same size, then a constant-time compare.
	const actual = await scrypt(
		password,
		valid ? salt : Buffer.alloc(16),
		valid ? expected.length : 64,
	);
	return valid && timingSafeEqual(actual, expected);
}

// A fixed, unusable hash for "no such user" / "no password set": same cost, never matches.
const DUMMY_HASH = `${HASH_PREFIX}${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

/** Why a new password is refused, or null when it's acceptable. */
export function passwordProblem(
	password: string,
	username?: string,
): "too_short" | "too_long" | "same_as_username" | null {
	if (password.length < MIN_PASSWORD) return "too_short";
	if (password.length > MAX_PASSWORD) return "too_long";
	if (username && password.trim().toLowerCase() === username.toLowerCase())
		return "same_as_username";
	return null;
}

export const normalizeUsername = (u: string) => u.trim().toLowerCase();
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
