// AUTH_TRANSPORT=socket: Tailscale Serve proxies to this Unix socket instead of the TCP port.
// Each request is forwarded to the app on 127.0.0.1 with the per-process mark that tells the
// gate it came through the socket (src/server/auth.ts). The socket file is mode 0600, so only
// its owner and root (tailscaled) can connect.
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { SOCKET_MARK_HEADER, socketSecret } from "./auth.ts";

export function startSocketProxy(socketPath: string, appPort: number) {
	mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
	rmSync(socketPath, { force: true });
	const server = Bun.serve({
		unix: socketPath,
		async fetch(request) {
			const url = new URL(request.url);
			const headers = new Headers(request.headers);
			headers.set(SOCKET_MARK_HEADER, socketSecret);
			const hasBody = request.method !== "GET" && request.method !== "HEAD";
			return fetch(`http://127.0.0.1:${appPort}${url.pathname}${url.search}`, {
				method: request.method,
				headers,
				body: hasBody ? request.body : undefined,
				redirect: "manual",
				// Pass compressed bodies through untouched (their headers say so).
				decompress: false,
			} as RequestInit);
		},
	});
	chmodSync(socketPath, 0o600);
	console.info(`[auth] listening on unix socket ${socketPath}`);
	return server;
}
