import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archivedAsset, syncAssetArchive } from "./asset-archive.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 10, 12);

let root: string;
let build: string;
let archive: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "asset-archive-"));
	build = join(root, "build");
	archive = join(root, "archive");
	await mkdir(build);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const sync = (now = NOW) => syncAssetArchive({ from: build, to: archive, now });
const age = (name: string, days: number) => {
	const at = new Date(NOW - days * DAY);
	return utimes(join(archive, name), at, at);
};

describe("syncAssetArchive", () => {
	test("archives the running build's files", async () => {
		await Bun.write(join(build, "app-1.js"), "one");
		await Bun.write(join(build, "styles-1.css"), "body{}");
		await sync();
		expect((await readdir(archive)).sort()).toEqual([
			"app-1.js",
			"styles-1.css",
		]);
		expect(await Bun.file(join(archive, "app-1.js")).text()).toBe("one");
	});

	test("keeps an earlier build's files while they are recent", async () => {
		await Bun.write(join(build, "app-1.js"), "one");
		await sync(NOW - 13 * DAY);
		await rm(join(build, "app-1.js"));
		await Bun.write(join(build, "app-2.js"), "two");
		await sync();
		expect((await readdir(archive)).sort()).toEqual(["app-1.js", "app-2.js"]);
	});

	test("drops files no build has shipped for two weeks", async () => {
		await Bun.write(join(build, "app-2.js"), "two");
		await mkdir(archive);
		await Bun.write(join(archive, "app-0.js"), "zero");
		await age("app-0.js", 15);
		await sync();
		expect(await readdir(archive)).toEqual(["app-2.js"]);
	});

	test("a long-running build's files start their retention at the last sync", async () => {
		await Bun.write(join(build, "app-1.js"), "one");
		await sync(NOW - 30 * DAY);
		await sync(NOW - DAY);
		await rm(join(build, "app-1.js"));
		await Bun.write(join(build, "app-2.js"), "two");
		await sync();
		expect((await readdir(archive)).sort()).toEqual(["app-1.js", "app-2.js"]);
		expect((await stat(join(archive, "app-1.js"))).mtimeMs).toBe(NOW - DAY);
	});

	test("repairs an interrupted copy", async () => {
		await Bun.write(join(build, "app-1.js"), "complete");
		await mkdir(archive);
		await Bun.write(join(archive, "app-1.js"), "comp");
		await sync();
		expect(await Bun.file(join(archive, "app-1.js")).text()).toBe("complete");
	});

	test("does nothing without a build output", async () => {
		await syncAssetArchive({ from: join(root, "missing"), to: archive });
		expect(await Bun.file(archive).exists()).toBe(false);
		expect(await readdir(root)).toEqual(["build"]);
	});
});

describe("archivedAsset", () => {
	beforeEach(async () => {
		await mkdir(archive);
		await Bun.write(join(archive, "styles-1.css"), "body{}");
		await Bun.write(join(root, "secret.txt"), "secret");
	});

	test("serves an archived file as an immutable asset", async () => {
		const res = await archivedAsset("/assets/styles-1.css", archive);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toStartWith("text/css");
		expect(res.headers.get("cache-control")).toContain("immutable");
	});

	test("answers a plain 404 for a file it does not have", async () => {
		const res = await archivedAsset("/assets/gone-1.css", archive);
		expect(res.status).toBe(404);
		expect(res.headers.get("content-type")).toStartWith("text/plain");
		expect(res.headers.get("cache-control")).toBeNull();
	});

	test("never reaches outside the archive", async () => {
		for (const path of [
			"/assets/../secret.txt",
			"/assets/%2e%2e/secret.txt",
			"/assets/..",
			"/assets/.hidden",
			"/assets/sub/styles-1.css",
			"/assets/",
		])
			expect((await archivedAsset(path, archive)).status).toBe(404);
	});
});
