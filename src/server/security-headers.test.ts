import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	contentSecurityPolicy,
	inlineScriptHashes,
	securityHeaders,
	withDocumentCsp,
} from "./security-headers.ts";

const sha = (s: string) =>
	`'sha256-${createHash("sha256").update(s).digest("base64")}'`;

describe("security headers", () => {
	test("frames, sniffing, referrer; HSTS only over https", () => {
		const h = securityHeaders({ https: true });
		expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
		expect(h["x-frame-options"]).toBe("DENY");
		expect(h["referrer-policy"]).toBe("same-origin");
		expect(h["strict-transport-security"]).toContain("max-age=");
		expect(
			securityHeaders({ https: false })["strict-transport-security"],
		).toBeUndefined();
	});

	test("hashes inline scripts only", () => {
		const html = `<script>a()</script><script type="module" src="/assets/x.js"></script><script data-x="">b()</script><script></script>`;
		expect(inlineScriptHashes(html)).toEqual([sha("a()"), sha("b()")]);
	});

	test("an HTML response gets a CSP naming its own inline scripts", async () => {
		const res = await withDocumentCsp(
			new Response("<html><script>boot()</script></html>", {
				status: 200,
				headers: { "content-type": "text/html; charset=utf-8" },
			}),
		);
		expect(res.headers.get("content-security-policy")).toBe(
			contentSecurityPolicy(["'self'", sha("boot()")]),
		);
		expect(await res.text()).toContain("boot()");
	});

	test("other responses pass through untouched", async () => {
		const res = new Response("{}", {
			headers: { "content-type": "application/json" },
		});
		expect(await withDocumentCsp(res)).toBe(res);
	});
});
