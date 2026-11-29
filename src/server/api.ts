// The JSON API under /api, behind the auth gate (src/server/auth.ts). One small router keeps
// every endpoint in one place and testable with plain Requests.
import { z } from "zod";
import { sqlite } from "#/db/index.ts";
import { syncRequest } from "#/lib/sync-ops.ts";
import { bootstrap } from "./bootstrap.ts";
import {
	customExerciseInput,
	exerciseDetail,
	saveCustomExercise,
	setArchived,
} from "./exercises.ts";
import { exportCsv, exportJson } from "./export.ts";
import { listHistory, sessionDetail } from "./history.ts";
import { HttpError, json } from "./http.ts";
import {
	archiveProgramme,
	comebackInput,
	createProgramme,
} from "./programme.ts";
import {
	deletePushSubscription,
	pushEnabled,
	pushToOwner,
	savePushSubscription,
} from "./push.ts";
import { cancelTimer, upsertTimer } from "./rest-timers.ts";
import { archiveRoutine, routineInput, saveRoutine } from "./routines.ts";
import { saveSettings } from "./settings.ts";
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
	[
		"POST",
		"/api/sync",
		async ({ request }) => ({
			results: applyOps((await body(request, syncRequest)).ops),
		}),
	],
	[
		"GET",
		"/api/sessions",
		({ url }) => {
			const before = Number(url.searchParams.get("before")) || null;
			return listHistory(before, 20);
		},
	],
	["GET", "/api/sessions/:id", ({ params }) => sessionDetail(params.id)],
	["GET", "/api/exercises/:id", ({ params }) => exerciseDetail(params.id)],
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
		"PUT",
		"/api/settings",
		async ({ request }) =>
			saveSettings(await body(request, z.record(z.string(), z.unknown()))),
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
			sent: await pushToOwner({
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
	try {
		const out = await route.handler({ request, params, url });
		return out instanceof Response ? out : json(out);
	} catch (err) {
		if (err instanceof HttpError)
			return json({ error: err.message }, { status: err.status });
		console.error("[api]", request.method, url.pathname, err);
		return json({ error: "server error" }, { status: 500 });
	}
}
