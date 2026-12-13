import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
	resolve: { tsconfigPaths: true },
	server: { allowedHosts: true },
	plugins: [
		// Cache-Control for every response, static files included (src/server/cache-control.ts).
		nitro({
			plugins: ["./src/server/nitro/cache-headers.ts"],
			hooks: {
				// Since nitro 3.0.261029-rc the client's /assets dir is registered with
				// `fallthrough: false`, so a file the running build doesn't have gets Nitro's own 404
				// and never reaches src/server.ts, which serves earlier builds' files from the asset
				// archive (src/server/asset-archive.ts). Let /assets fall through again. This runs
				// after Nitro registers the dir and before the server bundle is generated. Hashed
				// files keep the year-long immutable route rule, which Nitro adds separately.
				"vite:compile:before": (n) => {
					for (const asset of n.options.publicAssets)
						if (asset.baseURL === "/assets") asset.fallthrough = true;
				},
			},
		}),
		tailwindcss(),
		tanstackStart(),
		viteReact(),
		VitePWA({
			outDir: ".output/public",
			strategies: "injectManifest",
			srcDir: "src",
			filename: "sw.ts",
			registerType: "prompt",
			injectRegister: false,
			manifest: false,
			injectManifest: {
				globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2,webmanifest}"],
			},
			devOptions: { enabled: false },
		}),
	],
});
