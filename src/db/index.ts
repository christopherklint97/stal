import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "./schema/index.ts";

function open(path: string) {
	const sqlite = new Database(path, { create: true });
	sqlite.exec("PRAGMA journal_mode = WAL");
	sqlite.exec("PRAGMA foreign_keys = ON");
	sqlite.exec("PRAGMA busy_timeout = 5000");
	sqlite.exec("PRAGMA synchronous = NORMAL");
	return sqlite;
}

export const sqlite = open(process.env.DATABASE_URL ?? "dev.db");
export const db = drizzle(sqlite, { schema });
export type DB = typeof db;
export { schema };
