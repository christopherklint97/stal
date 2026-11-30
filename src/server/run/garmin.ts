// Garmin Connect Personal API (official, pull-only), for the owner's own data. The key in the
// environment is the owner account's: syncs run as the owner, imported runs and metrics are the
// owner's, and for every other account Garmin is simply not configured.
//
// Built against Garmin's published OpenAPI documentation for the Personal API and its official
// sample client (github.com/garmin/connect-personal-api-python). Not yet verified against a live
// key: every call checks its response shape and reports what it couldn't read instead of
// guessing.
// - Token: POST /personalapitoken-service/personal-api/personal-api-key/token with
//   "Authorization: ApiKey <key>" returns a JWT valid ~24 h; there is no refresh token, so a new
//   one is requested when less than an hour is left. The token lives in memory only.
// - Activities: /activitylist-service/activities/search/activities (date range, paged); the
//   original recording: /download-service/files/activity/{id} (a zip with the FIT file).
// - Health: daily summaries (resting HR, Body Battery), HRV, sleep, VO2max.
// The API key comes from the environment only and is never logged, stored or sent anywhere
// except the token endpoint. Rate limits aren't published: syncs run at most hourly (nightly
// by default) and stop on HTTP 429.
import { count, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { healthMetrics, runs, userSettings } from "#/db/schema/index.ts";
import { isoOf, localDay } from "#/engine/run/days.ts";
import { mine, mineAnd, ownerUserId, uid } from "../context.ts";
import { env } from "../env.ts";
import { unzip } from "./fit.ts";
import { type IngestResult, ingestFit, ingestRun, userTz } from "./runs.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const STATUS_KEY = "garmin.sync";
const FIRST_SYNC_DAYS = 30;
const OVERLAP_DAYS = 2;
const PAGE = 99;

export type GarminStatus = {
	configured: boolean;
	lastAttemptAt: number | null;
	lastSuccessAt: number | null;
	lastError: string | null;
	activities: number;
	metrics: number;
	/** Not yet confirmed against a live key (see the header). */
	verified: boolean;
};

export class GarminError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

type Stored = Omit<GarminStatus, "configured">;
const EMPTY: Stored = {
	lastAttemptAt: null,
	lastSuccessAt: null,
	lastError: null,
	activities: 0,
	metrics: 0,
	verified: false,
};

/** Sync status, in the owner's `user_setting` row (only the owner ever syncs). */
function stored(): Stored {
	const r = db
		.select()
		.from(userSettings)
		.where(mineAnd(userSettings, eq(userSettings.key, STATUS_KEY)))
		.get();
	return { ...EMPTY, ...((r?.value as Partial<Stored>) ?? {}) };
}

function store(s: Stored) {
	db.insert(userSettings)
		.values({ userId: uid(), key: STATUS_KEY, value: s })
		.onConflictDoUpdate({
			target: [userSettings.userId, userSettings.key],
			set: { value: s },
		})
		.run();
}

/** The current user is the owner, whose Garmin account the environment's key belongs to. */
const isOwner = () => uid() === ownerUserId();

/** A key is set and it is the current user's (the owner's); everyone else has no Garmin. */
export const garminConfigured = () => Boolean(env.GARMIN_API_KEY) && isOwner();

/** Runs and health values from Garmin kept so far. */
function totals(): { activities: number; metrics: number } {
	const activities =
		db
			.select({ n: count() })
			.from(runs)
			.where(
				mineAnd(runs, eq(runs.source, "garmin_api"), isNull(runs.deletedAt)),
			)
			.get()?.n ?? 0;
	const metrics =
		db
			.select({ n: count() })
			.from(healthMetrics)
			.where(mineAnd(healthMetrics, eq(healthMetrics.source, "garmin_api")))
			.get()?.n ?? 0;
	return { activities, metrics };
}

/** Data from a Garmin device is in use (Garmin's attribution rule for the coach and charts). */
export function garminHasData(): boolean {
	const t = totals();
	return t.activities > 0 || t.metrics > 0;
}

export function garminStatus(): GarminStatus {
	// Not the owner: nothing about the owner's sync (or key) shows.
	if (!isOwner()) return { configured: false, ...EMPTY, ...totals() };
	return { configured: garminConfigured(), ...stored(), ...totals() };
}

// --- HTTP --------------------------------------------------------------------------------

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: Fetch = (i, init) => fetch(i, init);
/** Tests swap the network for a fake. */
export function setGarminFetch(f: Fetch | null) {
	fetchImpl = f ?? ((i, init) => fetch(i, init));
	token = null;
}

let token: { value: string; exp: number } | null = null;

/** The JWT's `exp` (seconds) as epoch ms; 24 h from now if it can't be read. */
export function jwtExpiry(jwt: string, now = Date.now()): number {
	try {
		const part = jwt.split(".")[1] ?? "";
		const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
		if (typeof json.exp === "number") return json.exp * 1000;
	} catch {}
	return now + 24 * HOUR;
}

async function getToken(now = Date.now()): Promise<string> {
	if (token && token.exp - now > HOUR) return token.value;
	const key = env.GARMIN_API_KEY;
	if (!key) throw new GarminError(0, "No Garmin API key configured.");
	const res = await fetchImpl(
		`${env.GARMIN_API_BASE_URL}/personalapitoken-service/personal-api/personal-api-key/token`,
		{ method: "POST", headers: { Authorization: `ApiKey ${key}` } },
	);
	if (!res.ok) throw new GarminError(res.status, tokenError(res.status));
	const text = (await res.text()).trim();
	// The sample client reads a bare JWT; accept a JSON wrapper too without guessing further.
	let value = text;
	if (text.startsWith("{")) {
		// A parse error can quote the body, so it's replaced with a fixed message.
		let j: Record<string, unknown> = {};
		try {
			j = JSON.parse(text) as Record<string, unknown>;
		} catch {}
		value = String(j.token ?? j.accessToken ?? j.access_token ?? "");
	}
	if (value.split(".").length !== 3)
		throw new GarminError(
			res.status,
			"Garmin returned a token in an unexpected format.",
		);
	token = { value, exp: jwtExpiry(value, now) };
	return value;
}

function tokenError(status: number) {
	if (status === 401 || status === 403)
		return "Garmin rejected the API key. Check GARMIN_API_KEY (keys can be revoked in Garmin Connect).";
	if (status === 429)
		return "Garmin is rate limiting requests. The next sync tries again later.";
	return `Garmin token request failed (HTTP ${status}).`;
}

async function call(
	path: string,
	accept = "application/json",
	retry = true,
): Promise<Response | null> {
	const t = await getToken();
	const res = await fetchImpl(`${env.GARMIN_API_BASE_URL}${path}`, {
		headers: { Authorization: `Bearer ${t}`, Accept: accept },
	});
	if (res.status === 401 && retry) {
		token = null;
		return call(path, accept, false);
	}
	if (res.status === 204 || res.status === 404) return null;
	if (res.status === 429)
		throw new GarminError(
			429,
			"Garmin is rate limiting requests. The next sync tries again later.",
		);
	if (!res.ok)
		throw new GarminError(
			res.status,
			`Garmin request failed (HTTP ${res.status}).`,
		);
	return res;
}

async function getJson<T>(path: string): Promise<T | null> {
	const res = await call(path);
	if (!res) return null;
	return (await res.json()) as T;
}

// --- activities --------------------------------------------------------------------------

/** Activity summary fields from the activity search (OpenAPI ActivitySummary). */
export type GarminActivity = {
	activityId: number;
	activityName?: string;
	startTimeGMT?: string;
	beginTimestamp?: number;
	activityType?: { typeKey?: string };
	distance?: number;
	duration?: number;
	elapsedDuration?: number;
	movingDuration?: number;
	averageHR?: number;
	maxHR?: number;
	averageRunningCadenceInStepsPerMinute?: number;
	elevationGain?: number;
	vO2MaxValue?: number;
};

const isRunning = (a: GarminActivity) =>
	/running/.test(a.activityType?.typeKey ?? "");

function startOf(a: GarminActivity): number | null {
	if (typeof a.beginTimestamp === "number") return a.beginTimestamp;
	if (a.startTimeGMT) {
		const t = Date.parse(`${a.startTimeGMT.replace(" ", "T")}Z`);
		if (Number.isFinite(t)) return t;
	}
	return null;
}

async function syncActivities(
	from: string,
	to: string,
	tz: string,
): Promise<IngestResult[]> {
	const out: IngestResult[] = [];
	const known = new Set(
		db
			.select({ id: runs.externalId })
			.from(runs)
			.where(mineAnd(runs, isNotNull(runs.externalId)))
			.all()
			.map((r) => r.id),
	);
	for (let start = 0; start < 2000; start += PAGE) {
		const page = await getJson<GarminActivity[]>(
			`/activitylist-service/activities/search/activities?startDate=${from}&endDate=${to}&start=${start}&limit=${PAGE}`,
		);
		if (!page || !Array.isArray(page) || page.length === 0) break;
		for (const a of page) {
			if (!isRunning(a) || typeof a.activityId !== "number") continue;
			const ext = String(a.activityId);
			if (known.has(ext)) continue;
			out.push(await importActivity(a, tz));
			known.add(ext);
		}
		if (page.length < PAGE) break;
	}
	return out;
}

/** The original FIT (laps and series) when Garmin serves it; the summary otherwise. */
async function importActivity(
	a: GarminActivity,
	tz: string,
): Promise<IngestResult> {
	const ext = String(a.activityId);
	const name = `garmin-${ext}.fit`;
	try {
		const res = await call(
			`/download-service/files/activity/${ext}`,
			"application/octet-stream",
		);
		if (res) {
			const bytes = new Uint8Array(await res.arrayBuffer());
			const fit =
				bytes[0] === 0x50 && bytes[1] === 0x4b
					? unzip(bytes).find((e) => /\.fit$/i.test(e.name))?.data
					: bytes;
			if (fit) {
				const r = ingestFit(name, fit, tz, "garmin_api", ext, a.activityName);
				if (r.status !== "error") return r;
			}
		}
	} catch (err) {
		if (err instanceof GarminError && err.status === 429) throw err;
	}
	const startedAt = startOf(a);
	const durationS = a.elapsedDuration ?? a.duration;
	if (startedAt == null || durationS == null)
		return {
			file: name,
			status: "error",
			runId: null,
			reason: "Activity summary without a start or duration.",
		};
	const r = ingestRun(
		{
			startedAt,
			utcOffsetMin: null,
			sport: "running",
			subSport: a.activityType?.typeKey ?? null,
			distanceM: a.distance ?? null,
			durationS,
			movingS: a.movingDuration ?? a.duration ?? null,
			avgHr: a.averageHR != null ? Math.round(a.averageHR) : null,
			maxHr: a.maxHR != null ? Math.round(a.maxHR) : null,
			avgCadence:
				a.averageRunningCadenceInStepsPerMinute != null
					? Math.round(a.averageRunningCadenceInStepsPerMinute)
					: null,
			elevationGainM: a.elevationGain ?? null,
			laps: [],
			series: { t: [], hr: [], cadence: [], speed: [], altitude: [] },
		},
		{ source: "garmin_api", tz, externalId: ext, title: a.activityName ?? "" },
	);
	return { file: name, status: r.status, runId: r.runId };
}

// --- health metrics ----------------------------------------------------------------------

type Metric = { date: string; kind: string; value: number };

const n = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) ? v : null;

/** Daily summaries: resting heart rate and Body Battery (OpenAPI DailySummary). */
export function readDailySummaries(body: unknown): Metric[] {
	const data =
		(body as { data?: unknown[] } | null)?.data ??
		(Array.isArray(body) ? body : []);
	const out: Metric[] = [];
	for (const d of data as Record<string, unknown>[]) {
		const date = typeof d.calendarDate === "string" ? d.calendarDate : null;
		if (!date) continue;
		const hr = d.heartRate as Record<string, unknown> | undefined;
		const bb = d.bodyBattery as Record<string, unknown> | undefined;
		const rest = n(hr?.restingValue);
		if (rest != null) out.push({ date, kind: "resting_hr", value: rest });
		const hi = n(bb?.highestValue) ?? n(bb?.chargedValue);
		const lo = n(bb?.lowestValue);
		if (hi != null) out.push({ date, kind: "body_battery_high", value: hi });
		if (lo != null) out.push({ date, kind: "body_battery_low", value: lo });
	}
	return out;
}

export function readHrv(body: unknown): Metric[] {
	const xs =
		(body as { hrvSummaries?: Record<string, unknown>[] } | null)
			?.hrvSummaries ?? [];
	return xs.flatMap((h) => {
		const v = n(h.lastNightAvg);
		return typeof h.calendarDate === "string" && v != null
			? [{ date: h.calendarDate, kind: "hrv", value: v }]
			: [];
	});
}

export function readSleep(body: unknown): Metric[] {
	const xs = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
	return xs.flatMap((s) => {
		const date = typeof s.calendarDate === "string" ? s.calendarDate : null;
		if (!date) return [];
		const secs = ["deepSleepSeconds", "lightSleepSeconds", "remSleepSeconds"]
			.map((k) => n(s[k]))
			.filter((v): v is number => v != null);
		const score = n(
			(s.sleepScores as Record<string, Record<string, unknown>> | undefined)
				?.overall?.value,
		);
		return [
			...(secs.length
				? [
						{
							date,
							kind: "sleep_seconds",
							value: secs.reduce((a, b) => a + b, 0),
						},
					]
				: []),
			...(score != null ? [{ date, kind: "sleep_score", value: score }] : []),
		];
	});
}

export function readVo2max(body: unknown): Metric[] {
	const xs = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
	return xs.flatMap((m) => {
		const g = m.generic as Record<string, unknown> | undefined;
		const date = typeof g?.calendarDate === "string" ? g.calendarDate : null;
		const v = n(g?.vo2MaxPreciseValue) ?? n(g?.vo2MaxValue);
		return date && v != null ? [{ date, kind: "vo2max", value: v }] : [];
	});
}

async function syncHealth(from: string, to: string): Promise<number> {
	const metrics: Metric[] = [];
	const tryRead = async (path: string, read: (b: unknown) => Metric[]) => {
		try {
			const body = await getJson<unknown>(path);
			if (body != null) metrics.push(...read(body));
		} catch (err) {
			if (err instanceof GarminError && err.status === 429) throw err;
		}
	};
	await tryRead(
		`/usersummary-service/v2/dailysummaries?startDate=${from}&endDate=${to}`,
		readDailySummaries,
	);
	await tryRead(`/hrv-service/hrv/daily/${from}/${to}`, readHrv);
	await tryRead(
		`/sleep-service/sleep/dailySleepSummariesByDate?startDate=${from}&endDate=${to}`,
		readSleep,
	);
	await tryRead(
		`/metrics-service/metrics/maxmet/daily/${from}/${to}`,
		readVo2max,
	);
	for (const m of metrics)
		db.insert(healthMetrics)
			.values({
				...m,
				userId: uid(),
				source: "garmin_api",
				updatedAt: Date.now(),
			})
			.onConflictDoUpdate({
				target: [
					healthMetrics.userId,
					healthMetrics.date,
					healthMetrics.kind,
					healthMetrics.source,
				],
				set: { value: m.value, updatedAt: Date.now() },
			})
			.run();
	return metrics.length;
}

// --- sync --------------------------------------------------------------------------------

let running: Promise<GarminStatus> | null = null;

/** Pull new runs and health metrics since the last sync (overlapping two days). Owner only. */
export function syncGarmin(now = Date.now()): Promise<GarminStatus> {
	if (!garminConfigured()) return Promise.resolve(garminStatus());
	running ??= (async () => {
		const s = stored();
		const tz = userTz();
		const since = s.lastSuccessAt
			? s.lastSuccessAt - OVERLAP_DAYS * DAY
			: now - FIRST_SYNC_DAYS * DAY;
		// Garmin limits most ranges to 31 days.
		const fromDay = Math.max(localDay(since, tz), localDay(now, tz) - 30);
		const from = isoOf(fromDay);
		const to = isoOf(localDay(now, tz));
		const next: Stored = { ...s, lastAttemptAt: now };
		try {
			const acts = await syncActivities(from, to, tz);
			const metrics = await syncHealth(from, to);
			Object.assign(next, {
				lastSuccessAt: now,
				lastError: null,
				activities: acts.filter(
					(a) => a.status === "created" || a.status === "enriched",
				).length,
				metrics,
				verified: true,
			});
		} catch (err) {
			next.lastError =
				err instanceof GarminError ? err.message : "Garmin sync failed.";
			console.error("[garmin] sync failed:", next.lastError);
		}
		store(next);
		return garminStatus();
	})().finally(() => {
		running = null;
	});
	return running;
}

/** Nightly: once a day after 03:00 local, and never more than hourly. */
export function garminDue(now = Date.now()): boolean {
	if (!garminConfigured()) return false;
	const s = stored();
	if (s.lastAttemptAt && now - s.lastAttemptAt < HOUR) return false;
	const tz = userTz();
	const hour = Number(
		new Intl.DateTimeFormat("en-GB", {
			timeZone: tz,
			hour: "2-digit",
			hourCycle: "h23",
		}).format(new Date(now)),
	);
	const today = localDay(now, tz);
	const last = s.lastSuccessAt ? localDay(s.lastSuccessAt, tz) : null;
	return hour >= 3 && last !== today;
}

/** Latest value of each health metric, and its 7-day series. */
export function healthSummary(days = 14): {
	kind: string;
	latest: { date: string; value: number } | null;
	series: { date: string; value: number }[];
}[] {
	const rows = db.select().from(healthMetrics).where(mine(healthMetrics)).all();
	const cut = isoOf(localDay(Date.now(), userTz()) - days);

	const kinds = [
		"resting_hr",
		"hrv",
		"sleep_score",
		"sleep_seconds",
		"body_battery_high",
		"body_battery_low",
		"vo2max",
	];
	return kinds.map((kind) => {
		const series = rows
			.filter((r) => r.kind === kind && r.date > cut)
			.sort((a, b) => a.date.localeCompare(b.date))
			.map((r) => ({ date: r.date, value: r.value }));
		const all = rows
			.filter((r) => r.kind === kind)
			.sort((a, b) => b.date.localeCompare(a.date));
		return {
			kind,
			latest: all[0] ? { date: all[0].date, value: all[0].value } : null,
			series,
		};
	});
}
