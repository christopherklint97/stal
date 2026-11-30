// Service-worker caches that hold signed-in data (SSR pages and server-function GETs). They
// must not outlive the session: purge them on sign-out and when another user signs in on
// the same device. They must not outlive their build either: a cached page references
// hashed assets that only its own build is sure to have. Shared by the service worker
// (src/sw.ts) and the app.

/** Runtime caches with per-user content. The worker's real cache names add its build id. */
export const PAGES_CACHE = "pages";
export const DATA_CACHE = "data";
export const USER_CACHES = [PAGES_CACHE, DATA_CACHE] as const;

type PrecacheEntry = string | { url: string; revision?: string | null };

/**
 * Identifies a build by the files it ships (the precache manifest): any changed asset gives
 * another id. FNV-1a, enough to tell the builds on one device apart.
 */
export function buildIdOf(manifest: readonly PrecacheEntry[]): string {
	const entries = manifest
		.map((e) => (typeof e === "string" ? e : `${e.url}@${e.revision ?? ""}`))
		.sort();
	let hash = 0x811c9dc5;
	for (const char of entries.join("\n")) {
		hash ^= char.codePointAt(0) as number;
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

/** Cache names of one build's worker: it never reads pages another build cached. */
export function userCachesOf(buildId: string) {
	return {
		pages: `${PAGES_CACHE}-${buildId}`,
		data: `${DATA_CACHE}-${buildId}`,
	};
}

/** A per-user cache of any build, including the unversioned names older workers used. */
export function isUserCache(name: string): boolean {
	return USER_CACHES.some(
		(base) => name === base || name.startsWith(`${base}-`),
	);
}

/** Per-user caches left behind by other builds: deleted when a worker activates. */
export function staleUserCaches(
	names: readonly string[],
	buildId: string,
): string[] {
	const own = Object.values(userCachesOf(buildId));
	return names.filter((name) => isUserCache(name) && !own.includes(name));
}

/**
 * Whether a worker from before the per-build cache names ran here. That worker passed
 * documents from the browser's HTTP cache through as fresh, so the open pages may be weeks
 * old: the new worker reloads them once when it takes over.
 */
export function hasLegacyUserCaches(names: readonly string[]): boolean {
	return names.some((name) =>
		(USER_CACHES as readonly string[]).includes(name),
	);
}

/** A script or stylesheet of a build (hashed name under /assets/). */
export function isBuildAsset(pathname: string, destination: string): boolean {
	return (
		pathname.startsWith("/assets/") &&
		(destination === "script" || destination === "style")
	);
}

/** Minimum time between two recoveries of the same page (stops reload loops). */
export const STALE_RECOVERY_COOLDOWN_MS = 30_000;

type NavigableClient = { url: string; navigate(url: string): Promise<unknown> };

/**
 * Service-worker side of stale-page recovery. A page asked for a build asset the server
 * does not have, so its document is from another build and cannot run: drop the cached
 * pages and load the page again from the network. Works for documents that have no
 * recovery script of their own, since nothing has to run in the page. At most once per
 * page URL per cooldown, in case the asset is missing from the current build too.
 */
export function createStaleClientRecovery(deps: {
	getClient: (id: string) => Promise<NavigableClient | null | undefined>;
	purge: () => Promise<unknown>;
	now?: () => number;
}): (clientId: string) => Promise<boolean> {
	const now = deps.now ?? Date.now;
	const recovered = new Map<string, number>();
	return async (clientId) => {
		try {
			const client = clientId ? await deps.getClient(clientId) : null;
			if (typeof client?.navigate !== "function") return false;
			const last = recovered.get(client.url);
			if (last !== undefined && now() - last < STALE_RECOVERY_COOLDOWN_MS)
				return false;
			recovered.set(client.url, now());
			await deps.purge().catch(() => {});
			await client.navigate(client.url);
			return true;
		} catch {
			return false;
		}
	};
}

/** Header the page adds to API reads: which account the service worker may cache them for. */
export const USER_HEADER = "x-stal-user";

/** The cache key of an API read for one account, or null without an account. */
export function apiCacheKey(url: string, userId: string | null): string | null {
	if (!userId || !/^[\w-]{1,64}$/.test(userId)) return null;
	const u = new URL(url);
	u.searchParams.set("__user", userId);
	return u.href;
}

/** postMessage type understood by the service worker. */
export const PURGE_USER_CACHES = "PURGE_USER_CACHES";

/** localStorage key remembering whose data the caches were filled with. */
export const LAST_USER_KEY = "stal:last-user";

/**
 * Purge when the caches may hold someone else's data: the remembered user signed out
 * (current is null) or a different user is now signed in. Nothing is remembered on a
 * device's first visit, so there is nothing to purge.
 */
export function shouldPurgeForUser(
	previous: string | null,
	current: string | null,
): boolean {
	return previous !== null && previous !== current;
}

/** Ask the active service worker to purge, resolving once it confirms (or after a timeout). */
function askServiceWorker(timeoutMs: number): Promise<void> {
	const controller =
		typeof navigator !== "undefined"
			? navigator.serviceWorker?.controller
			: null;
	if (!controller) return Promise.resolve();
	return new Promise((resolve) => {
		const channel = new MessageChannel();
		const timer = setTimeout(resolve, timeoutMs);
		channel.port1.onmessage = () => {
			clearTimeout(timer);
			resolve();
		};
		controller.postMessage({ type: PURGE_USER_CACHES }, [channel.port2]);
	});
}

/**
 * Remove the per-user caches. Messages the service worker (it also clears its expiration
 * metadata) and deletes the caches from the page too, so it works even before a service
 * worker controls the page. Never throws.
 */
export async function purgeUserCaches(timeoutMs = 1500): Promise<void> {
	try {
		await askServiceWorker(timeoutMs);
		if (typeof caches !== "undefined") {
			const names = (await caches.keys()).filter(isUserCache);
			await Promise.all(names.map((name) => caches.delete(name)));
		}
	} catch {
		// Cache storage unavailable (private mode, old browser): nothing cached to leak.
	}
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): StorageLike | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

/**
 * Called whenever the signed-in user is known (null when signed out): purges the caches if
 * they belong to someone else and remembers the current user. Returns whether it purged.
 */
export async function syncCacheOwner(
	current: string | null,
	store: StorageLike | null = storage(),
	purge: () => Promise<void> = purgeUserCaches,
): Promise<boolean> {
	let previous: string | null = null;
	try {
		previous = store?.getItem(LAST_USER_KEY) ?? null;
	} catch {
		previous = null;
	}
	const purged = shouldPurgeForUser(previous, current);
	if (purged) await purge();
	try {
		if (current) store?.setItem(LAST_USER_KEY, current);
		else store?.removeItem(LAST_USER_KEY);
	} catch {
		// Storage disabled: we cannot remember the owner, purge-on-sign-out still applies.
	}
	return purged;
}

/** sessionStorage key: when the page last reloaded to recover from a missing build asset. */
export const STALE_RELOAD_KEY = "stal:stale-reload";

/**
 * Inline <head> script. A cached page from an older build references hashed CSS/JS that the
 * new deploy no longer serves, so it renders unstyled. When a same-origin stylesheet or
 * script fails to load (or Vite fails to preload a lazy chunk), drop the per-user page/data
 * caches and reload once; the guard stops reload loops when the server is really down.
 */
export const staleAssetRecoveryScript = `(function(){var K='${STALE_RELOAD_KEY}',C=/^(${USER_CACHES.join("|")})(-|$)/;function recover(){try{var last=+sessionStorage.getItem(K)||0;if(Date.now()-last<30000)return;sessionStorage.setItem(K,String(Date.now()))}catch(e){return}var done=function(){location.reload()};if(window.caches){caches.keys().then(function(ns){return Promise.all(ns.filter(function(n){return C.test(n)}).map(function(n){return caches.delete(n)}))}).then(done,done)}else done()}addEventListener('error',function(e){var t=e.target;if(!t||t===window)return;var u=t.tagName==='LINK'&&t.rel==='stylesheet'?t.href:t.tagName==='SCRIPT'?t.src:'';if(u&&u.indexOf(location.origin+'/')===0)recover()},true);addEventListener('vite:preloadError',function(e){e.preventDefault();recover()})})()`;
