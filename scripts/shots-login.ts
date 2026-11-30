// Sign in for the screenshot scripts. scripts/shots.sh claims the owner account of each
// throwaway database as SHOTS_USER with SHOTS_PASSWORD before the dev server starts.
import type { Page } from "@playwright/test";

export const SHOTS_USER = process.env.SHOTS_USER ?? "demo";
const SHOTS_PASSWORD = process.env.SHOTS_PASSWORD ?? "";

export async function signIn(page: Page, password = SHOTS_PASSWORD) {
	if (!password)
		throw new Error("SHOTS_PASSWORD is not set (run via scripts/shots.sh)");
	// The first load compiles the app on the dev server.
	await page.goto("/login", { timeout: 120_000 });
	await page.locator('input[name="username"]').fill(SHOTS_USER);
	await page.locator('input[name="password"]').fill(password);
	await Promise.all([
		page.waitForURL((u) => u.pathname !== "/login", { timeout: 120_000 }),
		page.locator('button[type="submit"]').click(),
	]);
}
