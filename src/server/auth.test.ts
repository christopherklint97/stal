import { describe, expect, test } from "bun:test";
import {
	type AuthConfig,
	gate,
	IDENTITY_HEADER,
	SOCKET_MARK_HEADER,
} from "./auth.ts";

const ORIGIN = "https://stal.example.ts.net";
const base: AuthConfig = {
	owner: "owner@example.com",
	transport: "tcp",
	publicOrigin: ORIGIN,
	devLogin: undefined,
	secret: "s3cr3t-mark-0000",
};

const req = (
	path: string,
	init: RequestInit & { headers?: Record<string, string> } = {},
) => new Request(`http://127.0.0.1:3290${path}`, init);
const owner = { [IDENTITY_HEADER]: "owner@example.com" };

describe("auth gate", () => {
	test("health is open", () => {
		expect(gate(req("/api/health"), base)).toBeNull();
		expect(
			gate(req("/api/health"), { ...base, transport: "socket" }),
		).toBeNull();
	});

	test("missing identity header: 401", async () => {
		const res = gate(req("/api/bootstrap"), base);
		expect(res?.status).toBe(401);
		expect(gate(req("/"), base)?.status).toBe(401);
	});

	test("wrong identity: 401", () => {
		const res = gate(
			req("/api/bootstrap", {
				headers: { [IDENTITY_HEADER]: "other@example.com" },
			}),
			base,
		);
		expect(res?.status).toBe(401);
		expect(
			gate(req("/api/bootstrap", { headers: { [IDENTITY_HEADER]: "" } }), base)
				?.status,
		).toBe(401);
	});

	test("owner reads; login compare ignores case", () => {
		expect(gate(req("/api/bootstrap", { headers: owner }), base)).toBeNull();
		expect(
			gate(
				req("/", { headers: { [IDENTITY_HEADER]: "Owner@Example.com" } }),
				base,
			),
		).toBeNull();
	});

	test("no owner configured: nobody gets in", () => {
		expect(
			gate(req("/", { headers: owner }), { ...base, owner: undefined })?.status,
		).toBe(401);
	});

	test("writes need the app's own Origin", () => {
		const post = (headers: Record<string, string>) =>
			gate(
				req("/api/sync", { method: "POST", headers: { ...owner, ...headers } }),
				base,
			);
		expect(post({})?.status).toBe(403);
		expect(post({ origin: "https://evil.example" })?.status).toBe(403);
		expect(
			post({ origin: ORIGIN, "sec-fetch-site": "cross-site" })?.status,
		).toBe(403);
		expect(post({ origin: ORIGIN })).toBeNull();
		expect(
			post({ origin: ORIGIN, "sec-fetch-site": "same-origin" }),
		).toBeNull();
		// identity is still checked first
		expect(
			gate(
				req("/api/sync", { method: "POST", headers: { origin: ORIGIN } }),
				base,
			)?.status,
		).toBe(401);
	});

	test("socket mode: the header is only trusted with the socket mark", () => {
		const socket = { ...base, transport: "socket" as const };
		expect(
			gate(req("/api/bootstrap", { headers: owner }), socket)?.status,
		).toBe(401);
		expect(
			gate(
				req("/api/bootstrap", {
					headers: { ...owner, [SOCKET_MARK_HEADER]: "guess" },
				}),
				socket,
			)?.status,
		).toBe(401);
		expect(
			gate(
				req("/api/bootstrap", {
					headers: { ...owner, [SOCKET_MARK_HEADER]: base.secret },
				}),
				socket,
			),
		).toBeNull();
		expect(
			gate(
				req("/api/bootstrap", {
					headers: {
						[IDENTITY_HEADER]: "other@example.com",
						[SOCKET_MARK_HEADER]: base.secret,
					},
				}),
				socket,
			)?.status,
		).toBe(401);
	});

	test("development login fills in only a missing header", () => {
		const dev = { ...base, devLogin: "owner@example.com" };
		expect(gate(req("/api/bootstrap"), dev)).toBeNull();
		expect(
			gate(
				req("/api/bootstrap", {
					headers: { [IDENTITY_HEADER]: "other@example.com" },
				}),
				dev,
			)?.status,
		).toBe(401);
	});
});
