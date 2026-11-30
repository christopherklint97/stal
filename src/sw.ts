/// <reference lib="webworker" />
import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { CacheExpiration, ExpirationPlugin } from "workbox-expiration";
import {
	addPlugins,
	cleanupOutdatedCaches,
	matchPrecache,
	precacheAndRoute,
} from "workbox-precaching";
import { registerRoute, setCatchHandler } from "workbox-routing";
import { NetworkFirst, NetworkOnly } from "workbox-strategies";
import {
	apiCacheKey,
	buildIdOf,
	createStaleClientRecovery,
	hasLegacyUserCaches,
	isBuildAsset,
	isUserCache,
	staleUserCaches,
	USER_HEADER,
	userCachesOf,
} from "./lib/pwa-cache.ts";

declare const self: ServiceWorkerGlobalScope;

const manifest = self.__WB_MANIFEST;
const buildId = buildIdOf(manifest);
const userCaches = userCachesOf(buildId);

// A new build takes over as soon as it is installed: a home-screen app is rarely closed.
self.addEventListener("install", () => {
	void self.skipWaiting();
});

// Revalidate while precaching, so a 404 the browser cached never fails an install.
addPlugins([
	{
		requestWillFetch: async ({ request }) =>
			new Request(request, { cache: "no-cache" }),
	},
]);
precacheAndRoute(manifest);
cleanupOutdatedCaches();

// Writes, exports, health and the account endpoints are never cached. (Workout writes go through the app's own
// IndexedDB outbox, not the service worker, so they survive offline either way.)
registerRoute(
	({ url }) =>
		/^\/api\/(sync|export|health|rest-timer|push|auth|me)\b/.test(url.pathname),
	new NetworkOnly(),
);

// The app shell and last-viewed API reads, so the app opens and history pages show offline.
registerRoute(
	({ request, url }) =>
		request.mode === "navigate" &&
		!url.pathname.startsWith("/api/") &&
		url.pathname !== "/login",
	new NetworkFirst({
		cacheName: userCaches.pages,
		networkTimeoutSeconds: 3,
		plugins: [
			{
				requestWillFetch: async ({ request }) => {
					try {
						return new Request(request, { cache: "no-store" });
					} catch {
						return request;
					}
				},
			},
			new CacheableResponsePlugin({ statuses: [200] }),
			new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 30 * 86400 }),
		],
	}),
);

registerRoute(
	({ request, url }) =>
		request.method === "GET" && url.pathname.startsWith("/api/"),
	new NetworkFirst({
		cacheName: userCaches.data,
		networkTimeoutSeconds: 4,
		plugins: [
			// API reads are cached per account: the key carries the user id the page sent
			// (USER_HEADER), so one account's cached data can never answer another's request,
			// even if the logout purge didn't run. Without the header nothing is cached or served.
			{
				cacheKeyWillBeUsed: async ({ request }) =>
					apiCacheKey(request.url, request.headers.get(USER_HEADER)) ??
					"/__stal-no-user__",
				cacheWillUpdate: async ({ request, response }) =>
					request.headers.get(USER_HEADER) ? response : null,
				cachedResponseWillBeUsed: async ({ request, cachedResponse }) =>
					request.headers.get(USER_HEADER) ? cachedResponse : null,
			},
			new CacheableResponsePlugin({ statuses: [200] }),
			new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 30 * 86400 }),
		],
	}),
);

// Offline and never visited: the precached offline page for navigations.
setCatchHandler(async ({ request }) => {
	if (request.mode === "navigate") {
		const offline =
			(await matchPrecache("/offline.html")) ??
			(await caches.match("/offline.html", { ignoreSearch: true }));
		if (offline) return offline;
	}
	return Response.error();
});

async function dropUserCache(name: string) {
	await caches.delete(name);
	await new CacheExpiration(name, { maxEntries: 1 }).delete();
}

async function purgeUserCaches() {
	const names = (await caches.keys()).filter(isUserCache);
	await Promise.all(names.map(dropUserCache));
}

// A page asking for a build asset the server no longer has was rendered by another build:
// reload it from the network.
const recoverStaleClient = createStaleClientRecovery({
	getClient: async (id) =>
		(await self.clients.get(id)) as WindowClient | undefined,
	purge: purgeUserCaches,
});
registerRoute(
	({ request, url, sameOrigin }) =>
		sameOrigin && isBuildAsset(url.pathname, request.destination),
	async ({ event, request }) => {
		let response = await fetch(request);
		if (response.status === 404)
			response = await fetch(new Request(request, { cache: "reload" }));
		if (response.status === 404 && event instanceof FetchEvent)
			event.waitUntil(recoverStaleClient(event.clientId));
		return response;
	},
);

self.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			const names = await caches.keys().catch(() => []);
			await Promise.all(
				staleUserCaches(names, buildId).map((name) =>
					dropUserCache(name).catch(() => {}),
				),
			);
			await self.clients.claim();
			if (!hasLegacyUserCaches(names)) return;
			for (const client of await self.clients.matchAll({ type: "window" }))
				client.navigate(client.url).catch(() => {});
		})(),
	);
});

type Declarative = {
	web_push?: number;
	notification?: {
		title: string;
		body?: string;
		navigate?: string;
		tag?: string;
	};
};

// The server sends declarative web push (src/server/push.ts). Safari shows those itself;
// other browsers deliver them here.
self.addEventListener("push", (event) => {
	let data: Declarative = {};
	try {
		data = (event.data?.json() ?? {}) as Declarative;
	} catch {
		data = { notification: { title: event.data?.text() ?? "Stål" } };
	}
	const n = data.notification ?? { title: "Stål" };
	event.waitUntil(
		self.registration.showNotification(n.title, {
			body: n.body,
			tag: n.tag,
			icon: "/icon-192.png",
			badge: "/badge.png",
			data: { url: n.navigate ?? "/" },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const url = (event.notification.data as { url?: string })?.url ?? "/";
	event.waitUntil(
		(async () => {
			const windows = await self.clients.matchAll({
				type: "window",
				includeUncontrolled: true,
			});
			for (const client of windows) {
				if ("focus" in client) {
					await client.focus();
					await (client as WindowClient).navigate(url).catch(() => {});
					return;
				}
			}
			await self.clients.openWindow(url);
		})(),
	);
});
