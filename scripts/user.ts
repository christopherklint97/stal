// Account admin from the server shell (there is no sign-up and no admin UI).
//
//   bun scripts/user.ts list
//   bun scripts/user.ts create <username> [--name "Display name"] [--role member|owner]
//   bun scripts/user.ts passwd <username>        set or reset a password; signs out everywhere
//   bun scripts/user.ts rename <old> <new>
//   bun scripts/user.ts signout <username>       end every session of a user
//
// In production run it inside the container:
//   docker compose exec app bun scripts/user.ts list
//
// Passwords are read from the terminal without echo (or one line from stdin when piped),
// never from arguments, so they don't end up in shell history or `ps`.
// The migration that added accounts created a placeholder owner, username "owner", with no
// password (nobody can sign in as it): `rename owner <you>` and `passwd <you>` claim it.
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
	hashPassword,
	normalizeUsername,
	passwordProblem,
	USERNAME_RE,
} from "../src/server/password.ts";

const dbPath = process.env.DATABASE_URL ?? "dev.db";

function die(msg: string): never {
	console.error(msg);
	process.exit(1);
}

function open() {
	const db = new Database(dbPath);
	db.exec("PRAGMA foreign_keys = ON");
	db.exec("PRAGMA busy_timeout = 5000");
	const ok = db
		.query("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
		.get();
	if (!ok) die(`${dbPath} has no users table: run the migrations first.`);
	return db;
}

type UserRow = {
	id: string;
	username: string;
	display_name: string;
	role: string;
	has_password: number;
	sessions: number;
};

function find(db: Database, username: string): UserRow | null {
	return db
		.query<UserRow, [string]>(
			`SELECT id, username, display_name, role, password_hash IS NOT NULL AS has_password,
			   (SELECT count(*) FROM auth_session s WHERE s.user_id = users.id) AS sessions
			 FROM users WHERE username = ?`,
		)
		.get(normalizeUsername(username));
}

function validName(raw: string | undefined): string {
	if (!raw) die("A username is required.");
	const u = normalizeUsername(raw);
	if (!USERNAME_RE.test(u))
		die(
			"Usernames are 2–32 characters: a–z, 0–9, '.', '_' or '-', starting with a letter or digit.",
		);
	return u;
}

/** Read a line from the terminal without echo, or from stdin when it's piped. */
async function readSecret(prompt: string): Promise<string> {
	const stdin = process.stdin;
	if (!stdin.isTTY) {
		const chunks: Buffer[] = [];
		for await (const c of stdin) chunks.push(Buffer.from(c));
		return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
	}
	process.stderr.write(prompt);
	stdin.setRawMode(true);
	stdin.resume();
	return new Promise((resolve) => {
		let value = "";
		const onData = (buf: Buffer) => {
			for (const ch of buf.toString("utf8")) {
				if (ch === "\r" || ch === "\n") {
					stdin.setRawMode(false);
					stdin.pause();
					stdin.off("data", onData);
					process.stderr.write("\n");
					resolve(value);
					return;
				}
				if (ch === "\u0003") {
					stdin.setRawMode(false);
					process.stderr.write("\n");
					process.exit(130);
				}
				if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
				else value += ch;
			}
		};
		stdin.on("data", onData);
	});
}

async function askPassword(username: string): Promise<string> {
	const first = await readSecret(`New password for ${username}: `);
	const problem = passwordProblem(first, username);
	if (problem === "too_short") die("Too short: use at least 10 characters.");
	if (problem === "too_long") die("Too long: at most 200 characters.");
	if (problem === "same_as_username")
		die("The password can't be the username.");
	if (process.stdin.isTTY) {
		const again = await readSecret("Again: ");
		if (again !== first) die("The passwords didn't match. Nothing changed.");
	}
	return first;
}

function flag(args: string[], name: string): string | undefined {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
}

const [cmd, ...args] = process.argv.slice(2);

switch (cmd) {
	case "list": {
		const db = open();
		const rows = db
			.query<UserRow, []>(
				`SELECT id, username, display_name, role, password_hash IS NOT NULL AS has_password,
				   (SELECT count(*) FROM auth_session s WHERE s.user_id = users.id AND s.expires_at > unixepoch() * 1000) AS sessions
				 FROM users ORDER BY created_at`,
			)
			.all();
		for (const r of rows)
			console.log(
				`${r.username.padEnd(20)} ${r.role.padEnd(7)} ${r.has_password ? "password set" : "NO PASSWORD "}  ${r.sessions} session(s)  ${r.display_name}`,
			);
		break;
	}
	case "create": {
		const username = validName(args[0]);
		const role = flag(args, "--role") ?? "member";
		if (role !== "member" && role !== "owner")
			die("--role is member or owner.");
		const db = open();
		if (find(db, username)) die(`${username} already exists.`);
		// The first account is the admin: the owner the migration created, claimed by renaming it.
		const claimed = db
			.query<{ n: number }, []>(
				"SELECT count(*) AS n FROM users WHERE password_hash IS NOT NULL",
			)
			.get();
		const placeholder = db
			.query<{ username: string }, []>(
				"SELECT username FROM users WHERE role = 'owner' AND password_hash IS NULL ORDER BY created_at LIMIT 1",
			)
			.get();
		if (!claimed?.n && placeholder)
			die(
				`Claim the owner account first (it holds the existing data and is the admin):\n  bun scripts/user.ts rename ${placeholder.username} ${username}\n  bun scripts/user.ts passwd ${username}`,
			);
		const password = await askPassword(username);
		const now = Date.now();
		db.query(
			`INSERT INTO users (id, username, display_name, password_hash, role, password_changed_at, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			randomUUID(),
			username,
			(flag(args, "--name") ?? "").slice(0, 60),
			await hashPassword(password),
			role,
			now,
			now,
			now,
		);
		console.log(`Created ${username} (${role}).`);
		break;
	}
	case "passwd": {
		const db = open();
		const user = find(db, validName(args[0]));
		if (!user) die("No such user.");
		const password = await askPassword(user.username);
		const hash = await hashPassword(password);
		const now = Date.now();
		db.transaction(() => {
			db.query(
				"UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?",
			).run(hash, now, now, user.id);
			db.query("DELETE FROM auth_session WHERE user_id = ?").run(user.id);
		})();
		console.log(
			`Password set for ${user.username}; ${user.sessions} session(s) signed out.`,
		);
		break;
	}
	case "rename": {
		const db = open();
		const user = find(db, validName(args[0]));
		if (!user) die("No such user.");
		const to = validName(args[1]);
		if (find(db, to)) die(`${to} already exists.`);
		db.query("UPDATE users SET username = ?, updated_at = ? WHERE id = ?").run(
			to,
			Date.now(),
			user.id,
		);
		console.log(`Renamed ${user.username} to ${to}.`);
		break;
	}
	case "signout": {
		const db = open();
		const user = find(db, validName(args[0]));
		if (!user) die("No such user.");
		const n = db
			.query("DELETE FROM auth_session WHERE user_id = ?")
			.run(user.id).changes;
		console.log(`Signed out ${n} session(s) of ${user.username}.`);
		break;
	}
	default:
		console.log(
			"Usage: bun scripts/user.ts list | create <username> [--name N] [--role member|owner] | passwd <username> | rename <old> <new> | signout <username>",
		);
		process.exit(cmd ? 1 : 0);
}
