export class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** JSON request to the app's own API. Network failures throw a TypeError (offline). */
export async function api<T>(
	path: string,
	init: { method?: string; body?: unknown; keepalive?: boolean } = {},
): Promise<T> {
	const res = await fetch(path, {
		method: init.method ?? (init.body === undefined ? "GET" : "POST"),
		headers:
			init.body === undefined
				? undefined
				: { "content-type": "application/json" },
		body: init.body === undefined ? undefined : JSON.stringify(init.body),
		credentials: "same-origin",
		cache: "no-store",
		keepalive: init.keepalive,
	});
	const data = (await res.json().catch(() => null)) as {
		error?: string;
	} | null;
	if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText);
	return data as T;
}
