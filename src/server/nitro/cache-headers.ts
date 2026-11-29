// Nitro runtime plugin (registered in vite.config.ts): the one place every response passes,
// after route rules and for static files, server-rendered pages and errors alike.
import type { NitroAppPlugin } from "nitro/types";
import { cacheControlFor } from "../cache-control.ts";

const plugin: NitroAppPlugin = (nitroApp) => {
	nitroApp.hooks.hook("response", (response, event) => {
		const value = cacheControlFor({
			pathname: new URL(event.req.url).pathname,
			status: response.status,
			contentType: response.headers.get("content-type"),
			current: response.headers.get("cache-control"),
		});
		if (!value) return;
		try {
			response.headers.set("cache-control", value);
		} catch {
			// Immutable headers (a response passed through from fetch): leave it.
		}
	});
};

export default plugin;
