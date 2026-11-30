// Security headers for every response (set by the Nitro plugin in ./nitro/cache-headers.ts, so
// static files, the login page and API errors get them too).

import { createHash } from "node:crypto";

/**
 * - Scripts only from this origin (the build's hashed files and the service worker), plus the
 *   exact inline scripts of the page being served: the app shell has a few (theme boot,
 *   stale-asset recovery, the router's per-route bootstrap), so `withDocumentCsp` hashes them
 *   per response. Nothing else inline can run.
 * - Styles allow inline: the toast library injects a <style> element.
 * - Nothing may frame the app (clickjacking), and forms only post to this origin.
 */
export function contentSecurityPolicy(scriptSrc: string[] = ["'self'"]) {
	return [
		"default-src 'self'",
		`script-src ${scriptSrc.join(" ")}`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"font-src 'self'",
		"connect-src 'self'",
		"worker-src 'self'",
		"manifest-src 'self'",
		"media-src 'self' data:",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join("; ");
}

export function securityHeaders(opts: {
	https: boolean;
	scriptSrc?: string[];
}): Record<string, string> {
	return {
		"content-security-policy": contentSecurityPolicy(opts.scriptSrc),
		"x-frame-options": "DENY",
		"x-content-type-options": "nosniff",
		"referrer-policy": "same-origin",
		"cross-origin-opener-policy": "same-origin",
		"permissions-policy":
			"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
		...(opts.https ? { "strict-transport-security": "max-age=31536000" } : {}),
	};
}

const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

/** `'sha256-…'` sources for every inline script in an HTML document. */
export function inlineScriptHashes(html: string): string[] {
	const hashes = new Set<string>();
	for (const m of html.matchAll(INLINE_SCRIPT)) {
		const body = m[1] ?? "";
		if (!body) continue;
		hashes.add(
			`'sha256-${createHash("sha256").update(body).digest("base64")}'`,
		);
	}
	return [...hashes];
}

/**
 * An HTML response with a CSP that allows exactly its own inline scripts. Other responses
 * pass through; the Nitro plugin gives them the default policy (scripts from 'self' only).
 */
export async function withDocumentCsp(response: Response): Promise<Response> {
	if (!response.headers.get("content-type")?.startsWith("text/html"))
		return response;
	const html = await response.text();
	const headers = new Headers(response.headers);
	headers.set(
		"content-security-policy",
		contentSecurityPolicy(["'self'", ...inlineScriptHashes(html)]),
	);
	return new Response(html, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
