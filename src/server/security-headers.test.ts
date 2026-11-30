import { describe, expect, test } from "bun:test";
import {
	contentSecurityPolicy,
	cspNonce,
	securityHeaders,
	withDocumentCsp,
} from "./security-headers.ts";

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

	test("an HTML response allows only inline scripts with its nonce", async () => {
		const res = withDocumentCsp(
			new Response('<html><script nonce="n0nce">boot()</script></html>', {
				status: 200,
				headers: { "content-type": "text/html; charset=utf-8" },
			}),
			"n0nce",
		);
		const csp = res.headers.get("content-security-policy") ?? "";
		expect(csp).toBe(contentSecurityPolicy(["'self'", "'nonce-n0nce'"]));
		const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src"));
		// No blanket inline allowance and no hashes: an injected <script> can't run.
		expect(scriptSrc).toBe("script-src 'self' 'nonce-n0nce'");
		expect(scriptSrc).not.toContain("unsafe");
		expect(scriptSrc).not.toContain("sha256-");
		expect(await res.text()).toContain("boot()");
	});

	test("nonces are fresh and unguessable", () => {
		const seen = new Set(Array.from({ length: 50 }, () => cspNonce()));
		expect(seen.size).toBe(50);
		for (const n of seen) expect(Buffer.from(n, "base64")).toHaveLength(16);
	});

	test("other responses pass through untouched", () => {
		const res = new Response("{}", {
			headers: { "content-type": "application/json" },
		});
		expect(withDocumentCsp(res, "n")).toBe(res);
	});
});
