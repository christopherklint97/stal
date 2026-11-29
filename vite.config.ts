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
		nitro({ plugins: ["./src/server/nitro/cache-headers.ts"] }),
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
