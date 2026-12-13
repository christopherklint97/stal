// Cache-Control for responses that do not set their own. Applied to everything the server
// sends, static files included, by the Nitro plugin in ./nitro/cache-headers.ts.

/** Files that must be revalidated on every use: a stale copy keeps a device on an old build. */
const REVALIDATE = new Set(["/sw.js", "/manifest.webmanifest"]);

/** Vendored exercise pictures: they only change with a new dataset commit. */
const PICTURES = "/exercise-images/";

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * The Cache-Control a response should get, or null to leave it as it is.
 *
 * - Errors are never stored. A 404 under /assets inherited the year-long `immutable` rule
 *   meant for hashed files, so browsers and the CDN kept answering 404 for a name that a
 *   later build (rollback, revert) ships again.
 * - Documents and redirects are never stored. Without `no-store` WebKit keeps every
 *   document in its HTTP cache and shows that copy, unvalidated, when it restores a page:
 *   weeks-old HTML whose hashed CSS and JS no longer exist.
 * - The service worker and the manifest are revalidated every time.
 * - Exercise pictures (public/exercise-images, from a pinned dataset commit) are kept a year.
 */
export function cacheControlFor(response: {
	pathname: string;
	status: number;
	contentType: string | null;
	current: string | null;
}): string | null {
	if (response.status >= 400) return "no-store";
	if (response.pathname.startsWith(PICTURES) && response.status === 200)
		return "public, max-age=31536000, immutable";
	if (response.current) return null;
	if (REVALIDATE.has(response.pathname)) return "no-cache";
	if (REDIRECTS.has(response.status)) return "no-store";
	if (response.contentType?.startsWith("text/html")) return "no-store";
	return null;
}
