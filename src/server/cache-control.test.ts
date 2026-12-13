import { describe, expect, test } from "bun:test";
import { cacheControlFor } from "./cache-control.ts";

const html = "text/html; charset=utf-8";
const of = (
	pathname: string,
	status: number,
	contentType: string | null,
	current: string | null = null,
) => cacheControlFor({ pathname, status, contentType, current });

describe("cacheControlFor", () => {
	test("documents are never stored", () => {
		expect(of("/", 200, html)).toBe("no-store");
		expect(of("/dashboard", 200, html)).toBe("no-store");
		expect(of("/offline.html", 200, html)).toBe("no-store");
	});

	test("redirects are never stored", () => {
		expect(of("/dashboard", 307, null)).toBe("no-store");
		expect(of("/old", 301, null)).toBe("no-store");
	});

	test("the service worker and manifest are revalidated on every use", () => {
		expect(of("/sw.js", 200, "text/javascript; charset=utf-8")).toBe(
			"no-cache",
		);
		expect(of("/sw.js", 304, null)).toBe("no-cache");
		expect(of("/manifest.webmanifest", 200, "application/manifest+json")).toBe(
			"no-cache",
		);
	});

	test("errors are never stored, whatever the route rule put on them", () => {
		const immutable = "public, max-age=31536000, immutable";
		expect(of("/assets/gone-abc.css", 404, "text/plain", immutable)).toBe(
			"no-store",
		);
		expect(of("/api/health", 500, "application/json")).toBe("no-store");
	});

	test("an explicit policy on a successful response is kept", () => {
		expect(
			of(
				"/assets/app-abc.js",
				200,
				"text/javascript",
				"public, max-age=31536000, immutable",
			),
		).toBeNull();
		expect(of("/api/files/x", 200, "image/png", "private, max-age=3600")).toBe(
			null,
		);
		expect(of("/shared", 200, html, "private, max-age=60")).toBeNull();
	});

	test("exercise pictures are cached for a year", () => {
		expect(
			of("/exercise-images/Bodyweight_Squat/0.jpg", 200, "image/jpeg"),
		).toBe("public, max-age=31536000, immutable");
		expect(of("/exercise-images/Nope/0.jpg", 404, "text/html")).toBe(
			"no-store",
		);
	});

	test("other responses are left alone", () => {
		expect(of("/api/health", 200, "application/json")).toBeNull();
		expect(of("/logo192.png", 200, "image/png")).toBeNull();
		expect(of("/logo192.png", 304, null)).toBeNull();
		expect(of("/api/realtime", 200, "text/event-stream")).toBeNull();
	});
});
