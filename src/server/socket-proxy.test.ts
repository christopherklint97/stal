import { afterAll, expect, test } from "bun:test";
import { statSync } from "node:fs";
import {
	type AuthConfig,
	gate,
	IDENTITY_HEADER,
	socketSecret,
} from "./auth.ts";
import { startSocketProxy } from "./socket-proxy.ts";

const config: AuthConfig = {
	owner: "owner@example.com",
	transport: "socket",
	publicOrigin: "https://stal.example.ts.net",
	devLogin: undefined,
	secret: socketSecret,
};
const app = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch: (r) => gate(r, config) ?? new Response("ok"),
});
const path = `/tmp/stal-test-${process.pid}/stal.sock`;
const proxy = startSocketProxy(path, app.port as number);
afterAll(() => {
	proxy.stop(true);
	app.stop(true);
});

test("requests through the socket carry the mark; direct TCP ones don't", async () => {
	expect(statSync(path).mode & 0o777).toBe(0o600);
	const headers = { [IDENTITY_HEADER]: "owner@example.com" };
	const viaSocket = await fetch("http://localhost/api/x", {
		unix: path,
		headers,
	} as RequestInit);
	expect(viaSocket.status).toBe(200);
	const direct = await fetch(`http://127.0.0.1:${app.port}/api/x`, { headers });
	expect(direct.status).toBe(401);
});
