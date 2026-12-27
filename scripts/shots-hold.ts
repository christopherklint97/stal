// Screenshots of timing a hold at iPhone size: an open set with its start button, getting ready,
// the clock running and past its target, the saved set, and a hold done one side at a time. Checks
// the saved seconds on the way. Run via scripts/shots.sh with SHOTS_SCRIPT=scripts/shots-hold.ts.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { en } from "../src/i18n/en.ts";
import { signIn } from "./shots-login.ts";

const THEME = process.env.THEME === "light" ? "light" : "dark";
const OUT = process.env.OUT ?? "shots";
mkdirSync(OUT, { recursive: true });
const m = en.workout;
const text = (s: string, n: number) => s.replace("{n}", String(n));

const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM || undefined,
});
const context = await browser.newContext({
	baseURL: process.env.BASE ?? "http://127.0.0.1:3297",
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 3,
	isMobile: true,
	hasTouch: true,
	colorScheme: THEME,
	locale: "en-GB",
	timezoneId: "Europe/Stockholm",
});
await context.addInitScript(
	(theme) => localStorage.setItem("stal-theme", theme),
	THEME,
);
const page = await context.newPage();
page.on("pageerror", (e) => console.log("page error:", e.message));
async function shot(name: string) {
	const file = join(OUT, `hold-${name}-${THEME}.png`);
	await page.screenshot({ path: file });
	console.log(file);
}
function check(what: string, got: unknown, ok: boolean) {
	if (!ok) throw new Error(`${what}: got ${got}`);
	console.log(`ok: ${what} (${got})`);
}

await signIn(page);
await page.goto("/");
await page
	.getByRole("button", { name: en.today.emptyWorkout })
	.click({ timeout: 120_000 });
await page.waitForURL("**/workout");
async function add(name: string) {
	await page
		.getByRole("button", { name: m.addExercise })
		.click({ timeout: 120_000 });
	await page.getByRole("searchbox").fill(name);
	await page
		.getByRole("dialog")
		.getByRole("button", { name: new RegExp(`^${name}`) })
		.first()
		.click();
	const card = page.locator(`main section[aria-label="${name}"]`);
	await card.waitFor();
	return card;
}
const seconds = (card: Awaited<ReturnType<typeof add>>, n: number) =>
	card.getByRole("textbox", {
		name: text(en.health.logger.secondsOf, n),
		exact: true,
	});
const button = (card: Awaited<ReturnType<typeof add>>, s: string, n: number) =>
	card.getByRole("button", { name: text(s, n), exact: true });

const plank = await add("Plank");
await shot("1-open");
await button(plank, m.hold.start, 1).click();
await page.waitForTimeout(1200);
await shot("2-ready");
// Leaving the page and reloading the app keeps the clock.
await page.waitForTimeout(6000);
await page.reload();
await plank.getByRole("timer").waitFor({ timeout: 60_000 });
await shot("3-running");
check(
	"no other clock can start",
	await button(plank, m.hold.start, 2).isDisabled(),
	await button(plank, m.hold.start, 2).isDisabled(),
);
await button(plank, m.hold.cancel, 1).click();
check(
	"cancel saves nothing",
	await seconds(plank, 1).inputValue(),
	(await seconds(plank, 1).inputValue()) === "",
);
// Past the target: the planned seconds are typed over by the time held.
await button(plank, m.hold.start, 1).click();
await page.waitForTimeout(5000 + 21_500);
await shot("4-past-target");
// A double tap: the second tap lands on the tick and must not undo the set.
await button(plank, m.hold.stop, 1).dblclick();
await button(plank, m.undoSet, 1).waitFor();
await page.waitForTimeout(700);
check(
	"a double tap on Stop keeps the set done",
	await button(plank, m.undoSet, 1).count(),
	(await button(plank, m.undoSet, 1).count()) === 1,
);
const held = Number(await seconds(plank, 1).inputValue());
check("the time held is saved", held, held >= 21 && held <= 23);
await page.getByRole("timer").first().waitFor();
await page.waitForTimeout(500);
await shot("5-saved-and-resting");

const side = await add("Side Bridge");
await seconds(side, 1).fill("30");
check(
	"typed seconds don't ask for the other side",
	await side.getByText(m.hold.otherSide).count(),
	(await side.getByText(m.hold.otherSide).count()) === 0,
);
await button(side, m.hold.start, 1).click();
check(
	"starting a hold ends the rest",
	await page.getByRole("timer").count(),
	(await page.getByRole("timer").count()) === 1,
);
await page.waitForTimeout(5000 + 4500);
await button(side, m.hold.stop, 1).click();
await side.getByText(m.hold.otherSide).waitFor();
await side.scrollIntoViewIfNeeded();
await shot("6-other-side");
const first = Number(await seconds(side, 1).inputValue());
// Cancelling the other side keeps the first.
await button(side, m.hold.startOther, 1).click();
await button(side, m.hold.cancel, 1).click();
await side.getByText(m.hold.otherSide).waitFor();
// Timing another set in between doesn't lose the side that waits.
await button(plank, m.hold.start, 2).click();
await button(plank, m.hold.cancel, 2).click();
await side.getByText(m.hold.otherSide).waitFor();
await button(side, m.hold.startOther, 1).click();
await page.waitForTimeout(5000 + 2500);
await button(side, m.hold.stop, 1).click();
await button(side, m.undoSet, 1).waitFor();
const both = Number(await seconds(side, 1).inputValue());
check(`the shorter side counts, first was ${first}`, both, both < first);
await browser.close();
