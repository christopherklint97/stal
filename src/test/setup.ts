// bun test preload: an in-memory DB built straight from the Drizzle schema (no migration files
// needed while developing).
process.env.DATABASE_URL = ":memory:";
process.env.DISABLE_JOBS = "1";
process.env.DATA_DIR = `/tmp/stal-test-${process.pid}`;
process.env.OWNER_LOGIN = "owner@example.com";
process.env.PUBLIC_URL = "https://stal.example.ts.net";

const { sqlite, schema } = await import("#/db/index.ts");
const { generateSQLiteDrizzleJson, generateSQLiteMigration } = await import(
	"drizzle-kit/api"
);
const statements = await generateSQLiteMigration(
	await generateSQLiteDrizzleJson({}),
	await generateSQLiteDrizzleJson(schema as Record<string, unknown>),
);
for (const sql of statements) sqlite.exec(sql);

export {};
