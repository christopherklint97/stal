// Security headers for every response (set by the Nitro plugin in ./nitro/cache-headers.ts, so
// static files, the login page and API errors get them too).

import { randomBytes } from "node:crypto";

/**
 * - Scripts only from this origin (the build's hashed files and the service worker). A page
 *   also allows inline scripts that carry its per-response nonce (`withDocumentCsp`): the router
 *   adds it to its own bootstrap scripts and the shell adds it to its two boot scripts. Any
 *   other inline script, injected or not, can't run.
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

/** A fresh nonce for one page's inline scripts (128 bits). */
export const cspNonce = () => randomBytes(16).toString("base64");

/**
 * An HTML response gets a CSP that allows only the inline scripts carrying `nonce`; the body
 * streams through untouched. Other responses pass through; the Nitro plugin gives them the
 * default policy (scripts from 'self' only).
 */
export function withDocumentCsp(response: Response, nonce: string): Response {
	if (!response.headers.get("content-type")?.startsWith("text/html"))
		return response;
	const headers = new Headers(response.headers);
	headers.set(
		"content-security-policy",
		contentSecurityPolicy(["'self'", `'nonce-${nonce}'`]),
	);
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
