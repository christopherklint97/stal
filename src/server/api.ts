// The JSON API under /api, behind the auth gate (src/server/auth.ts). One small router keeps
// every endpoint in one place and testable with plain Requests. Every handler runs as the
// signed-in user (src/server/context.ts); modules scope their queries by it.

import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, sqlite } from "#/db/index.ts";
import { painFlags, users } from "#/db/schema/index.ts";
import { REMINDER_KINDS } from "#/engine/health/reminders.ts";
import { localDay, weekOf } from "#/engine/run/days.ts";
import { workoutName } from "#/engine/run/workout.ts";
import { PERIODS } from "#/engine/stats.ts";
import { LOCALES } from "#/i18n/locale.ts";
import type { SessionDetail } from "#/lib/api-types.ts";
import { syncRequest } from "#/lib/sync-ops.ts";
import { adaptStatus, decisionFor } from "./adapt.ts";
import {
	authenticate,
	badOrigin,
	clearedCookie,
	clientIp,
	MAX_PASSWORD,
	passwordLimiter,
	passwordProblem,
	revokeSession,
	scryptSlots,
	setPassword,
	sleep,
	verifyPassword,
} from "./auth.ts";
import { bootstrap, me } from "./bootstrap.ts";
import {
	archiveConversation,
	getConversation,
	listConversations,
	sendMessage,
} from "./coach/agent.ts";
import {
	CoachUnavailable,
	coachEnabled,
	coachSettings,
	monthSpend,
	saveCoachSettings,
	unreachableMessage,
} from "./coach/client.ts";
import { createReview, latestReview } from "./coach/review.ts";
import { currentUser, owned, runAs, uid } from "./context.ts";
import {
	applyDraft,
	createDraft,
	draftPayload,
	getDraft,
	listDrafts,
	proposeRunnerStrength,
	rejectDraft,
} from "./drafts.ts";
import {
	engineState,
	groupSignals,
	liftStates,
	weeklyVolume,
} from "./engine.ts";
import { coachFixtures, env } from "./env.ts";
import {
	customExerciseInput,
	exerciseDetail,
	exerciseSessionsBefore,
	saveCustomExercise,
	setArchived,
} from "./exercises.ts";
import { exportCsv, exportJson } from "./export.ts";
import {
	activityInput,
	addExtraItem,
	dailyCheckinInput,
	deleteActivity,
	extraItemInput,
	goalInput,
	goalOf,
	itemInput,
	logActivity,
	nearToday,
	refitHealthWeek,
	removeExtraItem,
	saveDailyCheckin,
	saveGoal,
	updateItem,
} from "./health.ts";
import { harderInput, harderVersion } from "./health-drafts.ts";
import { listHistory, sessionDetail } from "./history.ts";
import { HttpError, json } from "./http.ts";
import {
	activeConfig,
	activeProgramme,
	addExtra,
	applyReactiveDeload,
	archiveProgramme,
	calendarWeek,
	comebackInput,
	createProgramme,
	dismissDeload,
	type Extra,
	extraInput,
	moveDayInput,
	moveLiftingDay,
	removeExtra,
	saveGymSettings,
	startNextBlock,
} from "./programme.ts";
import {
	deletePushSubscription,
	pushEnabled,
	pushToUser,
	savePushSubscription,
} from "./push.ts";
import { dismissReminder } from "./reminders.ts";
import { cancelTimer, upsertTimer } from "./rest-timers.ts";
import { archiveRoutine, routineInput, saveRoutine } from "./routines.ts";
import { encodeWorkout } from "./run/fit.ts";
import {
	garminHasData,
	garminStatus,
	healthSummary,
	syncGarmin,
} from "./run/garmin.ts";
import {
	afterCheckin,
	archiveRunPlan,
	createRunPlan,
	type HardClash,
	hardClashes,
	moveInput,
	moveRun,
	plannedRun,
	runDetailWithGate,
	runningState,
	runPlanInput,
	runSettingsInput,
	runsWithGate,
	updateRunSettings,
} from "./run/plan.ts";
import {
	checkinInput,
	createManualRun,
	deleteRun,
	manualRunInput,
	runFile,
	runPatch,
	saveCheckin,
	updateRun,
	uploadFiles,
	userTz,
} from "./run/runs.ts";
import { getUiPrefs, saveUiPrefs, uiPrefsInput } from "./settings.ts";
import { stats } from "./stats.ts";
import { applyOps } from "./sync.ts";

type Ctx = { request: Request; params: Record<string, string>; url: URL };
type Handler = (ctx: Ctx) => Response | Promise<Response> | unknown;

const MAX_BODY = 1_000_000;

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
	const length = Number(request.headers.get("content-length") ?? 0);
	if (length > MAX_BODY) throw new HttpError(413, "too large");
	const text = await request.text();
	if (text.length > MAX_BODY) throw new HttpError(413, "too large");
	let data: unknown;
	try {
		data = JSON.parse(text || "null");
	} catch {
		throw new HttpError(400, "invalid JSON");
	}
	const res = schema.safeParse(data);
	if (!res.success) {
		const issue = res.error.issues[0];
		throw new HttpError(
			400,
			`${issue?.path.join(".") || "body"}: ${issue?.message ?? "invalid"}`,
		);
	}
	return res.data;
}

const id = z.string().min(1).max(64);

/** A lifting-day change rolled back until he confirms it. */
const HELD = new Error("held for a confirm");

/**
 * A change to the lifting week (a move, an extra workout), checked against the run plan's rules
 * whenever there is one, shown or not. One that creates a hard clash waits for his confirm of
 * exactly those clashes: a change made elsewhere in between holds it again with the new list.
 * A hold is a 409, so an older app shows an error, never a change that didn't happen.
 */
function heldOnClash(
	confirm: readonly string[] | undefined,
	change: () => void,
	reply: { error: string; done: (warnings: string[]) => unknown },
): unknown {
	const before = new Set(hardClashes().map((c) => c.sig));
	let created: HardClash[] = [];
	try {
		db.transaction(() => {
			change();
			created = hardClashes().filter((c) => !before.has(c.sig));
			const sigs = created.map((c) => c.sig).sort();
			const seen = [...new Set(confirm ?? [])].sort();
			if (sigs.length && sigs.join("|") !== seen.join("|")) throw HELD;
		});
	} catch (e) {
		if (e !== HELD) throw e;
		return json(
			{
				error: reply.error,
				held: true,
				clashes: created.map((c) => c.text),
				signatures: created.map((c) => c.sig),
			},
			{ status: 409 },
		);
	}
	return reply.done(created.map((c) => c.text));
}

const routes: [method: string, pattern: string, handler: Handler][] = [
	[
		"GET",
		"/api/health",
		() => {
			sqlite.query("SELECT 1").get();
			return { ok: true };
		},
	],
	["GET", "/api/bootstrap", () => bootstrap()],
	// --- account ---
	["GET", "/api/me", () => me()],
	[
		"PUT",
		"/api/me",
		async ({ request }) => {
			const input = await body(
				request,
				z.object({
					locale: z.enum(LOCALES).nullable().optional(),
					displayName: z.string().trim().max(60).optional(),
				}),
			);
			const patch: Partial<typeof users.$inferInsert> = {
				updatedAt: Date.now(),
			};
			if (input.locale !== undefined) patch.locale = input.locale;
			if (input.displayName !== undefined)
				patch.displayName = input.displayName;
			db.update(users).set(patch).where(eq(users.id, uid())).run();
			return me();
		},
	],
	[
		"POST",
		"/api/auth/logout",
		() => {
			const { sessionId } = currentUser();
			if (sessionId) revokeSession(sessionId);
			const res = json({ ok: true });
			res.headers.append("set-cookie", clearedCookie());
			// Belt and braces: the app clears its own caches and IndexedDB before calling this.
			res.headers.set("clear-site-data", '"cache", "storage"');
			return res;
		},
	],
	[
		"POST",
		"/api/auth/password",
		async ({ request }) => {
			const input = await body(
				request,
				z.object({
					current: z.string().min(1).max(MAX_PASSWORD),
					next: z.string().min(1).max(MAX_PASSWORD),
				}),
			);
			const user = currentUser();
			const ip = clientIp(request);
			if (!ip) {
				console.error(
					JSON.stringify({
						event: "password_change_refused",
						reason: "no_peer_address",
					}),
				);
				throw new HttpError(503, "unavailable");
			}
			const limited = (retryAfterS: number) =>
				json(
					{ error: "rate_limited", retryAfterS },
					{ status: 429, headers: { "retry-after": String(retryAfterS) } },
				);
			// Counted before the password check, so parallel requests can't slip past the limit.
			const attempt = passwordLimiter.begin(ip, user.username);
			if (!attempt.ok) return limited(attempt.retryAfterS);
			if (attempt.delayMs) await sleep(attempt.delayMs);
			const release = scryptSlots.take();
			if (!release) {
				passwordLimiter.cancel(ip, user.username, attempt.at);
				return limited(1);
			}
			let signedOut: number;
			try {
				const row = db.select().from(users).where(eq(users.id, user.id)).get();
				if (!(await verifyPassword(input.current, row?.passwordHash)))
					throw new HttpError(403, "wrong_password");
				passwordLimiter.succeed(ip, user.username, attempt.at);
				const problem = passwordProblem(input.next, user.username);
				if (problem) throw new HttpError(400, problem);
				signedOut = await setPassword(
					user.id,
					input.next,
					user.sessionId ?? undefined,
				);
			} finally {
				release();
			}
			return { ok: true, signedOut };
		},
	],
	[
		"POST",
		"/api/sync",
		async ({ request }) => {
			const input = await body(request, syncRequest);
			// Queued on a device under another account: never apply it to this one.
			if (input.userId !== uid()) throw new HttpError(409, "user_mismatch");
			return { results: applyOps(input.ops) };
		},
	],
	[
		"GET",
		"/api/sessions",
		({ url }) => {
			const before = Number(url.searchParams.get("before")) || null;
			return listHistory(before, 20);
		},
	],
	[
		"GET",
		"/api/sessions/:id",
		({ params }): SessionDetail => ({
			...sessionDetail(params.id),
			decision: decisionFor(params.id),
		}),
	],
	[
		"GET",
		"/api/stats",
		({ url }) => {
			const period = url.searchParams.get("period") ?? "3m";
			const known = PERIODS.find((p) => p === period);
			if (!known) throw new HttpError(400, "unknown period");
			return stats(known);
		},
	],
	["GET", "/api/exercises/:id", ({ params }) => exerciseDetail(params.id)],
	[
		"GET",
		"/api/exercises/:id/sessions",
		({ params, url }) =>
			exerciseSessionsBefore(
				params.id,
				Number(url.searchParams.get("before")) || Infinity,
			),
	],
	[
		"POST",
		"/api/exercises",
		async ({ request }) => ({
			id: saveCustomExercise(await body(request, customExerciseInput)),
		}),
	],
	[
		"POST",
		"/api/exercises/:id/archive",
		async ({ request, params }) => {
			setArchived(
				params.id,
				(await body(request, z.object({ archived: z.boolean() }))).archived,
			);
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/routines",
		async ({ request }) => ({
			id: saveRoutine(await body(request, routineInput)),
		}),
	],
	[
		"POST",
		"/api/routines/:id/archive",
		({ params }) => {
			archiveRoutine(params.id);
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/programme",
		async ({ request }) => ({
			id: createProgramme(await body(request, comebackInput)),
		}),
	],
	[
		"POST",
		"/api/programme/:id/archive",
		({ params }) => {
			archiveProgramme(params.id);
			return { ok: true };
		},
	],
	[
		"GET",
		"/api/engine",
		() => {
			const programme = activeProgramme();
			return engineState({
				states: liftStates(),
				programme,
				config: activeConfig(),
			});
		},
	],
	[
		"GET",
		"/api/volume",
		({ url }) => {
			const from = Number(url.searchParams.get("from"));
			const to = Number(url.searchParams.get("to"));
			if (
				!Number.isFinite(from) ||
				!Number.isFinite(to) ||
				to <= from ||
				to - from > 31 * 86_400_000
			)
				throw new HttpError(400, "from/to must span at most 31 days");
			const now = Date.now();
			const programme = activeProgramme();
			// Targets are the current week's; past weeks show sets only.
			const targets =
				programme && now >= from && now < to
					? calendarWeek(programme, weekOf(localDay(now, userTz())), now)
							.targets
					: null;
			return { from, to, groups: weeklyVolume(from, to, targets) };
		},
	],
	[
		"PUT",
		"/api/programme/schedule",
		async ({ request }) => {
			const input = await body(request, moveDayInput);
			return heldOnClash(input.confirm, () => moveLiftingDay(input), {
				error: "this move creates a hard clash with the run plan",
				done: (warnings) => ({
					programme: activeProgramme(),
					moved: true,
					warnings,
				}),
			});
		},
	],
	[
		"POST",
		"/api/programme/extras",
		async ({ request }) => {
			const input = await body(request, extraInput);
			let extra: Extra | null = null;
			return heldOnClash(
				input.confirm,
				() => {
					extra = addExtra(input);
				},
				{
					error: "this workout creates a hard clash with the run plan",
					done: (warnings) => ({
						programme: activeProgramme(),
						extra,
						warnings,
					}),
				},
			);
		},
	],
	[
		"DELETE",
		"/api/programme/extras/:id",
		({ params }) => {
			removeExtra(params.id);
			return { programme: activeProgramme() };
		},
	],
	[
		"POST",
		"/api/programme/deload",
		async ({ request }) => {
			const { action } = await body(
				request,
				z.object({ action: z.enum(["apply", "dismiss"]) }),
			);
			if (action === "dismiss") dismissDeload();
			else {
				const e = engineState({
					states: liftStates(),
					programme: activeProgramme(),
					config: activeConfig(),
				});
				if (!e.deload.recommend)
					throw new HttpError(409, "no deload recommended");
				applyReactiveDeload(
					e.deload.signals.filter((x) => x.hit).map((x) => x.code),
				);
			}
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/programme/next-block",
		async ({ request }) => {
			const { weeks } = await body(
				request,
				z.object({ weeks: z.number().int().min(4).max(6) }),
			);
			const programme = activeProgramme();
			const since = programme
				? Date.parse(`${programme.startDate}T00:00:00Z`)
				: 0;
			// Signals over the last block (at most 6 weeks back).
			const from = Math.max(since, Date.now() - 6 * 7 * 86_400_000);
			const states = liftStates();
			return startNextBlock(weeks, groupSignals(from, states));
		},
	],
	[
		"GET",
		"/api/drafts",
		({ url }) =>
			listDrafts(url.searchParams.get("status")?.split(",").filter(Boolean)),
	],
	[
		"POST",
		"/api/drafts",
		async ({ request }) => {
			const input = await body(
				request,
				z.object({
					payload: draftPayload,
					rationale: z.string().max(600).default(""),
				}),
			);
			return createDraft({
				source: "engine",
				payload: input.payload,
				rationale: input.rationale,
			});
		},
	],
	["GET", "/api/drafts/:id", ({ params }) => getDraft(params.id)],
	["POST", "/api/drafts/:id/apply", ({ params }) => applyDraft(params.id)],
	["POST", "/api/drafts/:id/reject", ({ params }) => rejectDraft(params.id)],
	[
		"POST",
		"/api/pain-flags/:id/clear",
		({ params }) => {
			db.update(painFlags)
				.set({ clearedAt: Date.now() })
				.where(owned(painFlags, params.id))
				.run();
			return { ok: true };
		},
	],
	[
		"GET",
		"/api/coach",
		() => ({
			enabled: coachEnabled(),
			keyMissing: !env.OPENROUTER_API_KEY,
			fixtures: coachFixtures,
			settings: coachSettings(),
			spend: monthSpend(),
			conversations: listConversations(),
			garminData: garminHasData(),
		}),
	],
	[
		"PUT",
		"/api/coach/settings",
		async ({ request }) =>
			saveCoachSettings(
				await body(
					request,
					z.object({
						monthlyCapUsd: z.number().min(0).max(1000).optional(),
						weeklyReviewAuto: z.boolean().optional(),
					}),
				),
			),
	],
	[
		"GET",
		"/api/coach/conversations/:id",
		({ params }) => getConversation(params.id),
	],
	[
		"POST",
		"/api/coach/conversations/:id/archive",
		({ params }) => {
			archiveConversation(params.id);
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/coach/messages",
		async ({ request }) => {
			const input = await body(
				request,
				z.object({
					conversationId: id.nullable().default(null),
					text: z.string().min(1).max(4000),
				}),
			);
			return sendMessage(input);
		},
	],
	// What the rules engine decided after the latest workout and when the AI coach runs.
	["GET", "/api/adapt", () => adaptStatus()],
	["GET", "/api/coach/review", () => latestReview()],
	["POST", "/api/coach/review", () => createReview({ trigger: "manual" })],
	// --- goal profile (Health & energy, research 05) ---
	["GET", "/api/goal", () => goalOf()],
	[
		"POST",
		"/api/reminders/:kind/dismiss",
		({ params }) => {
			const kind = REMINDER_KINDS.find((k) => k === params.kind);
			if (!kind) throw new HttpError(400, "unknown reminder");
			return dismissReminder(kind);
		},
	],
	[
		"PUT",
		"/api/goal",
		async ({ request }) => saveGoal(await body(request, goalInput)),
	],
	[
		"PUT",
		"/api/checkins",
		async ({ request }) => {
			const c = await body(request, dailyCheckinInput);
			nearToday(c.date);
			return saveDailyCheckin(c);
		},
	],
	[
		"POST",
		"/api/activities",
		async ({ request }) => {
			const a = await body(request, activityInput);
			nearToday(a.date);
			return logActivity(a);
		},
	],
	["DELETE", "/api/activities/:id", ({ params }) => deleteActivity(params.id)],
	[
		"POST",
		"/api/week/harder",
		async ({ request }) => harderVersion(await body(request, harderInput)),
	],
	[
		"PATCH",
		"/api/week/items/:id",
		async ({ request, params }) =>
			updateItem(params.id, await body(request, itemInput)),
	],
	[
		"POST",
		"/api/week/items",
		async ({ request }) => addExtraItem(await body(request, extraItemInput)),
	],
	[
		"DELETE",
		"/api/week/items/:id",
		({ params }) => {
			removeExtraItem(params.id);
			return { removed: true };
		},
	],
	// --- running ---
	["GET", "/api/running", () => runningState()],
	[
		"POST",
		"/api/running/plan",
		async ({ request }) => createRunPlan(await body(request, runPlanInput)),
	],
	[
		"POST",
		"/api/running/plan/archive",
		() => {
			archiveRunPlan();
			return { ok: true };
		},
	],
	[
		"PUT",
		"/api/running/settings",
		async ({ request }) =>
			updateRunSettings(await body(request, runSettingsInput)),
	],
	[
		"POST",
		"/api/running/planned/:key/move",
		async ({ request, params }) =>
			moveRun(params.key, (await body(request, moveInput)).date),
	],
	[
		"GET",
		"/api/running/planned/:key/workout.fit",
		({ params }) => {
			const { run, easyHr, step } = plannedRun(params.key);
			const name = workoutName(run, step);
			const bytes = encodeWorkout({
				name,
				steps: run.steps,
				easyTarget: easyHr
					? { kind: "hr", low: easyHr[0], high: easyHr[1] }
					: { kind: "open" },
			});
			return new Response(new Blob([new Uint8Array(bytes)]), {
				headers: {
					"content-type": "application/vnd.ant.fit",
					"content-disposition": `attachment; filename="${name.replace(/[^\w-]+/g, "-").toLowerCase()}.fit"`,
					"cache-control": "no-store",
				},
			});
		},
	],
	["POST", "/api/running/strength", () => proposeRunnerStrength()],
	[
		"GET",
		"/api/runs",
		({ url }) => runsWithGate(Number(url.searchParams.get("before")) || null),
	],
	[
		"POST",
		"/api/runs",
		async ({ request }) => createManualRun(await body(request, manualRunInput)),
	],
	["POST", "/api/runs/upload", ({ request }) => uploadFiles(request)],
	["GET", "/api/runs/:id", ({ params }) => runDetailWithGate(params.id)],
	[
		"PATCH",
		"/api/runs/:id",
		async ({ request, params }) =>
			updateRun(params.id, await body(request, runPatch)),
	],
	[
		"DELETE",
		"/api/runs/:id",
		({ params }) => {
			deleteRun(params.id);
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/runs/:id/checkin",
		async ({ request, params }) => {
			saveCheckin(params.id, await body(request, checkinInput));
			return { gate: afterCheckin(params.id) };
		},
	],
	[
		"GET",
		"/api/runs/:id/file",
		({ params }) => {
			const f = runFile(params.id);
			return new Response(new Blob([new Uint8Array(f.data)]), {
				headers: {
					"content-type": "application/vnd.ant.fit",
					"content-disposition": `attachment; filename="${f.name.replace(/[^\w.-]+/g, "-")}"`,
					"cache-control": "no-store",
				},
			});
		},
	],
	[
		"GET",
		"/api/garmin",
		() => ({ status: garminStatus(), health: healthSummary() }),
	],
	["POST", "/api/garmin/sync", async () => ({ status: await syncGarmin() })],
	[
		"PUT",
		"/api/settings",
		async ({ request }) =>
			saveGymSettings(await body(request, z.record(z.string(), z.unknown()))),
	],
	[
		"PUT",
		"/api/settings/ui",
		async ({ request }) => {
			// Read the old value after the body, so the read and the write can't straddle another
			// request's toggle and both see no change.
			const input = await body(request, uiPrefsInput);
			const before = getUiPrefs().running;
			const ui = saveUiPrefs(input);
			// Runs in or out of her Health & energy week: refit the walks, keep her edits.
			if (ui.running !== before) refitHealthWeek();
			return ui;
		},
	],
	[
		"POST",
		"/api/rest-timer",
		async ({ request }) => {
			upsertTimer(
				await body(
					request,
					z.object({
						id,
						endsAt: z.number().int().positive(),
						label: z.string().max(120),
						sessionId: id.nullable(),
					}),
				),
			);
			return { ok: true, push: pushEnabled };
		},
	],
	[
		"POST",
		"/api/rest-timer/:id/cancel",
		({ params }) => {
			cancelTimer(params.id);
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/push/subscribe",
		async ({ request }) => {
			const input = await body(
				request,
				z.object({
					endpoint: z.string().url().max(2000),
					keys: z.object({
						p256dh: z.string().min(1).max(200),
						auth: z.string().min(1).max(100),
					}),
				}),
			);
			savePushSubscription(input, request.headers.get("user-agent"));
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/push/unsubscribe",
		async ({ request }) => {
			deletePushSubscription(
				(await body(request, z.object({ endpoint: z.string().max(2000) })))
					.endpoint,
			);
			return { ok: true };
		},
	],
	[
		"POST",
		"/api/push/test",
		async () => ({
			sent: await pushToUser({
				title: "Stål",
				body: "Notifications work.",
				path: "/settings",
				tag: "test",
			}),
		}),
	],
	[
		"GET",
		"/api/export",
		({ url }) => {
			const date = new Date().toISOString().slice(0, 10);
			if (url.searchParams.get("format") === "csv")
				return new Response(exportCsv(), {
					headers: {
						"content-type": "text/csv; charset=utf-8",
						"content-disposition": `attachment; filename="stal-sets-${date}.csv"`,
						"cache-control": "no-store",
					},
				});
			return json(exportJson(), {
				headers: {
					"content-disposition": `attachment; filename="stal-export-${date}.json"`,
				},
			});
		},
	],
];

/** Every API route (method + pattern), for tests that must cover all of them. */
export const apiRoutes = routes.map(([method, pattern]) => ({
	method,
	pattern,
}));

const compiled = routes.map(([method, pattern, handler]) => {
	const names: string[] = [];
	const re = new RegExp(
		`^${pattern.replace(/:(\w+)/g, (_, n: string) => {
			names.push(n);
			return "([^/]+)";
		})}$`,
	);
	return { method, re, names, handler };
});

export async function handleApi(request: Request): Promise<Response> {
	const url = new URL(request.url);
	const matches = compiled.filter((r) => r.re.test(url.pathname));
	if (matches.length === 0)
		return json({ error: "not found" }, { status: 404 });
	const method = request.method === "HEAD" ? "GET" : request.method;
	const route = matches.find((r) => r.method === method);
	if (!route) return json({ error: "method not allowed" }, { status: 405 });
	const m = url.pathname.match(route.re) as RegExpMatchArray;
	const params = Object.fromEntries(
		route.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]),
	);
	if (url.pathname === "/api/health")
		return json(await route.handler({ request, params, url }));
	// The server entry already gated this request; check again here so the API can never run
	// without a user, whoever calls it.
	if (badOrigin(request)) return json({ error: "bad_origin" }, { status: 403 });
	const auth = authenticate(request);
	if (!auth) return json({ error: "unauthenticated" }, { status: 401 });
	return runAs(auth.user, () => dispatch(route.handler, request, params, url));
}

async function dispatch(
	handler: Handler,
	request: Request,
	params: Record<string, string>,
	url: URL,
): Promise<Response> {
	try {
		const out = await handler({ request, params, url });
		return out instanceof Response ? out : json(out);
	} catch (err) {
		if (err instanceof HttpError)
			return json({ error: err.message }, { status: err.status });
		if (err instanceof CoachUnavailable)
			return json({ error: err.message, reason: err.reason }, { status: 503 });
		if (url.pathname.startsWith("/api/coach/")) {
			console.error("[coach]", err);
			return json(
				{
					error: unreachableMessage(),
					reason: "upstream",
				},
				{ status: 502 },
			);
		}
		console.error("[api]", request.method, url.pathname, err);
		return json({ error: "server error" }, { status: 500 });
	}
}
