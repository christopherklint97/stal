// Hashed build files (/assets/*) of earlier builds, kept servable for a while. A page that
// outlives a deploy (an open tab, an offline copy, a document the browser restored) still
// asks for the files of the build that rendered it. Without them it shows as unstyled HTML
// and its lazy chunks fail. Lives on the data volume, so it survives the image swap.
import { copyFile, mkdir, readdir, rm, stat, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env } from "./env.ts";

const KEEP_MS = 14 * 86_400_000;
const IMMUTABLE = "public, max-age=31536000, immutable";
/** One file directly under /assets/: no path separators, no dot-files. */
const ASSET_PATH = /^\/assets\/([\w-][\w.-]*)$/;

export const assetArchiveDir = join(env.DATA_DIR, "asset-archive");
/** The running build's files. The server starts in the directory that holds `.output`. */
const buildAssetsDir = resolve(".output/public/assets");

const sizeOf = (path: string) =>
	stat(path).then(
		(s) => s.size,
		() => -1,
	);

/**
 * Copy the running build's files into the archive and stamp them with `now`, so a file's
 * mtime is the last time a build that ships it was running. Files no build has shipped for
 * `keepMs` are deleted. Runs at start and every few hours (jobs/asset-archive.ts).
 */
export async function syncAssetArchive({
	from = buildAssetsDir,
	to = assetArchiveDir,
	now = Date.now(),
	keepMs = KEEP_MS,
} = {}): Promise<void> {
	const entries = await readdir(from, { withFileTypes: true }).catch(
		() => null,
	);
	if (!entries) return; // No build output (dev server).
	const live = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
	await mkdir(to, { recursive: true });
	const stamp = new Date(now);
	for (const name of live) {
		const target = join(to, name);
		// Same name, same content (the name carries the content hash); a different size is
		// an interrupted copy.
		if ((await sizeOf(target)) !== (await sizeOf(join(from, name))))
			await copyFile(join(from, name), target);
		await utimes(target, stamp, stamp);
	}
	for (const name of await readdir(to)) {
		if (live.has(name)) continue;
		const { mtimeMs } = await stat(join(to, name));
		if (now - mtimeMs > keepMs) await rm(join(to, name), { force: true });
	}
}

/**
 * Answer a request for /assets/<file> that the running build does not have (Nitro serves
 * its own files before the request gets here): the archived file, or a plain 404 instead
 * of a server-rendered not-found page.
 */
export async function archivedAsset(
	pathname: string,
	dir = assetArchiveDir,
): Promise<Response> {
	const name = ASSET_PATH.exec(pathname)?.[1];
	const file = name ? Bun.file(join(dir, name)) : null;
	if (file && (await file.exists()))
		return new Response(file, {
			headers: { "content-type": file.type, "cache-control": IMMUTABLE },
		});
	return new Response("Not found", {
		status: 404,
		headers: { "content-type": "text/plain; charset=utf-8" },
	});
}
