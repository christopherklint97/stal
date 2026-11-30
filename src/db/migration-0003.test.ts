// Migration 0003 (accounts) on a database with data in every table: all of it ends up with
// the placeholder owner, nothing is lost, and no table is rebuilt.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const dir = new URL("../../drizzle/", import.meta.url);
const statements = (tag: string) =>
	readFileSync(new URL(`${tag}.sql`, dir), "utf8")
		.split("--> statement-breakpoint")
		.map((s) => s.trim())
		.filter(Boolean);

const BEFORE = [
	"0000_cultured_firebrand",
	"0001_phase2_engine_coach",
	"0002_phase3_running",
];

type Col = { name: string; type: string; notnull: number; pk: number };

/** A row for any table: a value for every column, typed by its declared affinity. */
function fill(db: Database, table: string, n: number) {
	const cols = db.query<Col, []>(`PRAGMA table_info("${table}")`).all();
	const values = cols.map((c) => {
		if (c.name === "archived") return 1;
		const t = c.type.toUpperCase();
		if (t.includes("INT")) return n;
		if (t.includes("REAL")) return n + 0.5;
		if (t.includes("BLOB")) return new Uint8Array([n]);
		if (c.name === "source" && table === "exercise") return "custom";
		if (c.name === "key" && table === "app_setting")
			return ["gym", "coach", "garmin.sync", "vapid"][n % 4];
		return `${table}-${c.name}-${n}`;
	});
	db.query(
		`INSERT INTO "${table}" (${cols.map((c) => `"${c.name}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
	).run(...values);
}

function tables(db: Database): string[] {
	return db
		.query<{ name: string }, []>(
			"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
		)
		.all()
		.map((r) => r.name);
}

describe("migration 0003", () => {
	const db = new Database(":memory:");
	db.exec("PRAGMA foreign_keys = OFF");
	for (const tag of BEFORE) for (const s of statements(tag)) db.exec(s);
	const old = tables(db);
	for (const t of old) for (let n = 0; n < 4; n++) fill(db, t, n);
	const counts = Object.fromEntries(
		old.map((t) => [
			t,
			db.query<{ n: number }, []>(`SELECT count(*) n FROM "${t}"`).get()?.n,
		]),
	);
	const sqlBefore = Object.fromEntries(
		db
			.query<{ name: string; sql: string }, []>(
				"SELECT name, sql FROM sqlite_master WHERE type='table'",
			)
			.all()
			.map((r) => [r.name, r.sql]),
	);
	const migration = statements("0003_multi_user");
	for (const s of migration) db.exec(s);

	test("additive: no table is dropped, rebuilt or renamed", () => {
		for (const s of migration) {
			expect(s.replace(/^--.*$/gm, "")).not.toMatch(
				/DROP TABLE|RENAME TO|__new_|INSERT INTO `__/i,
			);
		}
		const after = tables(db);
		for (const t of old) expect(after).toContain(t);
	});

	test("no row lost (app settings moved to the owner)", () => {
		for (const t of old) {
			const n = db
				.query<{ n: number }, []>(`SELECT count(*) n FROM "${t}"`)
				.get()?.n;
			if (t === "app_setting") expect(n).toBe((counts[t] ?? 0) - 3);
			else expect({ t, n }).toEqual({ t, n: counts[t] });
		}
	});

	test("a placeholder owner without a password owns every personal row", () => {
		const owners = db
			.query<
				{
					id: string;
					username: string;
					password_hash: string | null;
					role: string;
				},
				[]
			>("SELECT id, username, password_hash, role FROM users")
			.all();
		expect(owners).toHaveLength(1);
		const owner = owners[0];
		expect(owner?.username).toBe("owner");
		expect(owner?.password_hash).toBeNull();
		expect(owner?.role).toBe("owner");

		let personal = 0;
		for (const t of old) {
			const cols = db.query<Col, []>(`PRAGMA table_info("${t}")`).all();
			const col = cols.find((c) => c.name === "user_id");
			// The old table definition stays as it was, plus the new column.
			if (col) {
				personal++;
				expect(sqlBefore[t]).not.toContain("user_id");
				const wrong = db
					.query<{ n: number }, [string]>(
						`SELECT count(*) n FROM "${t}" WHERE user_id IS NULL OR user_id != ?`,
					)
					.get(owner?.id as string)?.n;
				expect({ t, wrong }).toEqual({ t, wrong: 0 });
			}
		}
		expect(personal).toBeGreaterThanOrEqual(15);
		// Shared tables stay shared.
		for (const shared of ["exercise", "app_setting"]) {
			const cols = db.query<Col, []>(`PRAGMA table_info("${shared}")`).all();
			expect(cols.some((c) => c.name === "user_id")).toBe(false);
		}
	});

	test("custom exercises go to the owner; hidden ones become the owner's preference", () => {
		const owner = db
			.query<{ id: string }, []>("SELECT id FROM users")
			.get()?.id;
		const ex = db
			.query<
				{ id: string; owner_user_id: string | null; archived: number },
				[]
			>("SELECT id, owner_user_id, archived FROM exercise")
			.all();
		for (const e of ex) {
			expect(e.owner_user_id).toBe(owner as string);
			expect(e.archived).toBe(0);
		}
		const prefs = db
			.query<{ user_id: string; hidden: number }, []>(
				"SELECT user_id, hidden FROM user_exercise_pref",
			)
			.all();
		expect(prefs).toHaveLength(ex.length);
		expect(prefs.every((p) => p.user_id === owner && p.hidden === 1)).toBe(
			true,
		);
	});

	test("personal settings move to the owner; server settings stay shared", () => {
		const moved = db
			.query<{ key: string }, []>("SELECT key FROM user_setting ORDER BY key")
			.all()
			.map((r) => r.key);
		expect(moved).toEqual(["coach", "garmin.sync", "gym"]);
		const left = db
			.query<{ key: string }, []>("SELECT key FROM app_setting")
			.all()
			.map((r) => r.key);
		expect(left).toEqual(["vapid"]);
	});

	test("foreign keys to users hold", () => {
		const bad = db
			.query<{ table: string; parent: string }, []>("PRAGMA foreign_key_check")
			.all()
			.filter((r) => r.parent === "users");
		expect(bad).toEqual([]);
	});
});
