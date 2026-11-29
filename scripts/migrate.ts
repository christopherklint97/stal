import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

const dbPath = process.env.DATABASE_URL ?? "dev.db";
console.log(`[migrate] applying migrations to ${dbPath}`);
const sqlite = new Database(dbPath, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL");
sqlite.exec("PRAGMA foreign_keys = ON");
migrate(drizzle(sqlite), {
	migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
});
sqlite.close();
console.log("[migrate] done");
