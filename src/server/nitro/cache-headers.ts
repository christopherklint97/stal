// Nitro runtime plugin (registered in vite.config.ts): the one place every response passes,
// after route rules and for static files, server-rendered pages and errors alike.
import type { NitroAppPlugin } from "nitro/types";
import { cacheControlFor } from "../cache-control.ts";
import { securityHeaders } from "../security-headers.ts";

// The dev server injects its own inline scripts and a websocket: no CSP there.
const csp = process.env.NODE_ENV === "production";
// HSTS only when the public address is https (never for plain-http local runs).
const https = process.env.PUBLIC_URL?.startsWith("https:") ?? false;

const plugin: NitroAppPlugin = (nitroApp) => {
	nitroApp.hooks.hook("response", (response, event) => {
		const value = cacheControlFor({
			pathname: new URL(event.req.url).pathname,
			status: response.status,
			contentType: response.headers.get("content-type"),
			current: response.headers.get("cache-control"),
		});
		try {
			if (value) response.headers.set("cache-control", value);
			for (const [name, v] of Object.entries(securityHeaders({ https }))) {
				if (name === "content-security-policy" && !csp) continue;
				// A document's CSP (with its inline-script hashes) is set by the server entry.
				if (!response.headers.has(name)) response.headers.set(name, v);
			}
		} catch {
			// Immutable headers (a response passed through from fetch): leave it.
		}
	});
};

export default plugin;
