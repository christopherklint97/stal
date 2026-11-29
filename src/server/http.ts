export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export function json(data: unknown, init: ResponseInit = {}): Response {
	const headers = new Headers(init.headers);
	if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
	return Response.json(data, { ...init, headers });
}
