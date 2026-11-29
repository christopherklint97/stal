import { describe, expect, mock, test } from "bun:test";
import {
	buildIdOf,
	createStaleClientRecovery,
	hasLegacyUserCaches,
	isBuildAsset,
	isUserCache,
	LAST_USER_KEY,
	STALE_RECOVERY_COOLDOWN_MS,
	STALE_RELOAD_KEY,
	shouldPurgeForUser,
	staleAssetRecoveryScript,
	staleUserCaches,
	syncCacheOwner,
	userCachesOf,
} from "./pwa-cache.ts";

function memoryStore(initial: Record<string, string> = {}) {
	const map = new Map(Object.entries(initial));
	return {
		map,
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => {
			map.set(k, v);
		},
		removeItem: (k: string) => {
			map.delete(k);
		},
	};
}

describe("shouldPurgeForUser", () => {
	test("first visit: nothing to purge", () => {
		expect(shouldPurgeForUser(null, "u1")).toBe(false);
		expect(shouldPurgeForUser(null, null)).toBe(false);
	});
	test("same user: keep caches", () => {
		expect(shouldPurgeForUser("u1", "u1")).toBe(false);
	});
	test("signed out or switched account: purge", () => {
		expect(shouldPurgeForUser("u1", null)).toBe(true);
		expect(shouldPurgeForUser("u1", "u2")).toBe(true);
	});
});

describe("syncCacheOwner", () => {
	test("remembers the first user without purging", async () => {
		const store = memoryStore();
		const purge = mock(async () => {});
		expect(await syncCacheOwner("u1", store, purge)).toBe(false);
		expect(purge).not.toHaveBeenCalled();
		expect(store.map.get(LAST_USER_KEY)).toBe("u1");
	});

	test("purges on account switch and records the new owner", async () => {
		const store = memoryStore({ [LAST_USER_KEY]: "u1" });
		const purge = mock(async () => {});
		expect(await syncCacheOwner("u2", store, purge)).toBe(true);
		expect(purge).toHaveBeenCalledTimes(1);
		expect(store.map.get(LAST_USER_KEY)).toBe("u2");
	});

	test("purges once after sign-out and forgets the owner", async () => {
		const store = memoryStore({ [LAST_USER_KEY]: "u1" });
		const purge = mock(async () => {});
		expect(await syncCacheOwner(null, store, purge)).toBe(true);
		expect(store.map.has(LAST_USER_KEY)).toBe(false);
		expect(await syncCacheOwner(null, store, purge)).toBe(false);
		expect(purge).toHaveBeenCalledTimes(1);
	});

	test("tolerates disabled storage", async () => {
		const broken = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
			removeItem: () => {
				throw new Error("denied");
			},
		};
		expect(await syncCacheOwner("u1", broken, async () => {})).toBe(false);
	});
});

describe("staleAssetRecoveryScript", () => {
	function run(now = 100_000) {
		const listeners: Record<string, (e: unknown) => void> = {};
		const session = new Map<string, string>();
		const deleted: string[] = [];
		const reload = mock(() => {});
		const env = {
			addEventListener: (type: string, fn: (e: unknown) => void) => {
				listeners[type] = fn;
			},
			sessionStorage: {
				getItem: (k: string) => session.get(k) ?? null,
				setItem: (k: string, v: string) => session.set(k, v),
			},
			location: { origin: "https://app.test", reload },
			caches: {
				keys: async () => [
					"pages",
					"data-1abc",
					"pages-1abc",
					"assets",
					"workbox-precache-v2-https://app.test/",
				],
				delete: async (name: string) => {
					deleted.push(name);
					return true;
				},
			},
			Date: { now: () => now },
		};
		new Function(...Object.keys(env), "window", staleAssetRecoveryScript)(
			...Object.values(env),
			env,
		);
		return { listeners, session, deleted, reload };
	}
	const flush = () => new Promise((r) => setTimeout(r, 0));

	test("a failed same-origin stylesheet purges page caches and reloads once", async () => {
		const { listeners, session, deleted, reload } = run();
		const link = {
			tagName: "LINK",
			rel: "stylesheet",
			href: "https://app.test/assets/old.css",
		};
		listeners.error({ target: link });
		await flush();
		expect(deleted.sort()).toEqual(["data-1abc", "pages", "pages-1abc"]);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(session.get(STALE_RELOAD_KEY)).toBe("100000");
		listeners.error({ target: link });
		await flush();
		expect(reload).toHaveBeenCalledTimes(1);
	});

	test("ignores cross-origin assets and non-asset errors", async () => {
		const { listeners, reload } = run();
		listeners.error({
			target: { tagName: "SCRIPT", src: "https://cdn.other/x.js" },
		});
		listeners.error({
			target: { tagName: "IMG", src: "https://app.test/a.png" },
		});
		await flush();
		expect(reload).not.toHaveBeenCalled();
	});

	test("recovers from a failed lazy chunk preload", async () => {
		const { listeners, reload } = run();
		const preventDefault = mock(() => {});
		listeners["vite:preloadError"]({ preventDefault });
		await flush();
		expect(preventDefault).toHaveBeenCalled();
		expect(reload).toHaveBeenCalledTimes(1);
	});
});

describe("build-scoped caches", () => {
	const build = [
		{ url: "assets/app-1.js", revision: null },
		{ url: "offline.html", revision: "r1" },
	];

	test("the build id follows the shipped files, not their order", () => {
		const id = buildIdOf(build);
		expect(id).toMatch(/^[0-9a-z]+$/);
		expect(buildIdOf([...build].reverse())).toBe(id);
		expect(
			buildIdOf([{ url: "assets/app-2.js", revision: null }, build[1]]),
		).not.toBe(id);
		expect(
			buildIdOf([build[0], { url: "offline.html", revision: "r2" }]),
		).not.toBe(id);
		expect(buildIdOf(["assets/app-1.js"])).toBe(buildIdOf(["assets/app-1.js"]));
	});

	test("each build gets its own page and data cache", () => {
		expect(userCachesOf("1abc")).toEqual({
			pages: "pages-1abc",
			data: "data-1abc",
		});
	});

	test("recognises per-user caches of any build, and nothing else", () => {
		for (const name of ["pages", "data", "pages-1abc", "data-zz9"])
			expect(isUserCache(name)).toBe(true);
		for (const name of [
			"assets",
			"workbox-precache-v2-https://app.test/",
			"database",
		])
			expect(isUserCache(name)).toBe(false);
	});

	test("caches of other builds are stale, the worker's own are kept", () => {
		const names = [
			"pages",
			"data",
			"pages-old",
			"data-old",
			"pages-new",
			"data-new",
			"assets",
		];
		expect(staleUserCaches(names, "new")).toEqual([
			"pages",
			"data",
			"pages-old",
			"data-old",
		]);
	});

	test("only unversioned caches mark a worker from before build-scoped names", () => {
		expect(hasLegacyUserCaches(["assets", "pages"])).toBe(true);
		expect(hasLegacyUserCaches(["data"])).toBe(true);
		expect(hasLegacyUserCaches(["pages-old", "data-old", "assets"])).toBe(
			false,
		);
	});
});

describe("isBuildAsset", () => {
	test("scripts and stylesheets under /assets/", () => {
		expect(isBuildAsset("/assets/app-1.js", "script")).toBe(true);
		expect(isBuildAsset("/assets/styles-1.css", "style")).toBe(true);
	});
	test("not fonts, images, fetches or files elsewhere", () => {
		expect(isBuildAsset("/assets/figtree-1.woff2", "font")).toBe(false);
		expect(isBuildAsset("/assets/app-1.js", "")).toBe(false);
		expect(isBuildAsset("/sw.js", "script")).toBe(false);
	});
});

describe("createStaleClientRecovery", () => {
	function setup() {
		let time = 1_000_000;
		const purge = mock(async () => {});
		const navigate = mock(async (_url: string) => null);
		const clients: Record<string, unknown> = {
			page: { url: "https://app.test/dashboard?source=pwa", navigate },
			other: { url: "https://app.test/lists", navigate },
			worker: { url: "https://app.test/worker.js" },
		};
		const recover = createStaleClientRecovery({
			getClient: async (id) => clients[id] as never,
			purge,
			now: () => time,
		});
		return {
			recover,
			purge,
			navigate,
			advance: (ms: number) => {
				time += ms;
			},
		};
	}

	test("purges the page caches, then reloads the page from the network", async () => {
		const { recover, purge, navigate } = setup();
		expect(await recover("page")).toBe(true);
		expect(purge).toHaveBeenCalledTimes(1);
		expect(navigate).toHaveBeenCalledWith(
			"https://app.test/dashboard?source=pwa",
		);
	});

	test("one page's burst of missing assets reloads it once", async () => {
		const { recover, navigate } = setup();
		const results = await Promise.all([
			recover("page"),
			recover("page"),
			recover("page"),
		]);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(navigate).toHaveBeenCalledTimes(1);
	});

	test("does not loop when the reloaded page is still missing an asset", async () => {
		const { recover, navigate, advance } = setup();
		await recover("page");
		advance(STALE_RECOVERY_COOLDOWN_MS - 1);
		expect(await recover("page")).toBe(false);
		advance(1);
		expect(await recover("page")).toBe(true);
		expect(navigate).toHaveBeenCalledTimes(2);
	});

	test("pages are recovered independently", async () => {
		const { recover, navigate } = setup();
		expect(await recover("page")).toBe(true);
		expect(await recover("other")).toBe(true);
		expect(navigate).toHaveBeenCalledTimes(2);
	});

	test("ignores requests without a window to reload", async () => {
		const { recover, purge } = setup();
		expect(await recover("")).toBe(false);
		expect(await recover("gone")).toBe(false);
		expect(await recover("worker")).toBe(false);
		expect(purge).not.toHaveBeenCalled();
	});

	test("a failed purge or navigation is not fatal", async () => {
		const navigate = mock(async () => {
			throw new Error("navigation failed");
		});
		const recover = createStaleClientRecovery({
			getClient: async () => ({ url: "https://app.test/", navigate }),
			purge: async () => {
				throw new Error("no cache storage");
			},
		});
		expect(await recover("page")).toBe(false);
		expect(navigate).toHaveBeenCalledTimes(1);
	});
});
