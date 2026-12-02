import { USER_HEADER } from "./pwa-cache.ts";

export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		/** The error response's body, for errors that carry more than a message. */
		readonly data: unknown = null,
	) {
		super(message);
	}
}

let apiUser: string | null = null;

/** The signed-in account, sent with reads so the service worker caches them per account. */
export function setApiUser(id: string | null): void {
	apiUser = id;
}

/** The session is gone (expired, revoked, password changed elsewhere): back to the login page. */
export function toLogin(): void {
	if (typeof location === "undefined" || location.pathname === "/login") return;
	const next = location.pathname + location.search;
	location.assign(
		next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`,
	);
}

/** JSON request to the app's own API. Network failures throw a TypeError (offline). */
export async function api<T>(
	path: string,
	init: {
		method?: string;
		body?: unknown;
		keepalive?: boolean;
		/** Default true: a 401 sends the page to the login screen. */
		redirectOn401?: boolean;
	} = {},
): Promise<T> {
	const res = await fetch(path, {
		method: init.method ?? (init.body === undefined ? "GET" : "POST"),
		headers: {
			...(init.body === undefined
				? {}
				: { "content-type": "application/json" }),
			...(apiUser ? { [USER_HEADER]: apiUser } : {}),
		},
		body: init.body === undefined ? undefined : JSON.stringify(init.body),
		credentials: "same-origin",
		cache: "no-store",
		keepalive: init.keepalive,
	});
	const data = (await res.json().catch(() => null)) as {
		error?: string;
	} | null;
	if (res.status === 401 && init.redirectOn401 !== false) toLogin();
	if (!res.ok)
		throw new ApiError(res.status, data?.error ?? res.statusText, data);
	return data as T;
}
