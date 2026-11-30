// Security headers for every response (set by the Nitro plugin in ./nitro/cache-headers.ts, so
// static files, the login page and API errors get them too).

/**
 * - Scripts only from this origin (the build's hashed files and the service worker). The app
 *   shell's bootstrap scripts are inline; their hashes are added at build time? No: the shell
 *   is rendered per request, so `script-src` allows the exact inline hashes listed in
 *   INLINE_SCRIPT_HASHES when there are any, otherwise 'self' only.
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
