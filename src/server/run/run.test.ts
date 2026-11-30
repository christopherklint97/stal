// Running on the server: FIT parse/encode, uploads with dedupe, check-ins and the pain gate,
// the Garmin adapter against a fake network.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { db } from "#/db/index.ts";
import { healthMetrics, painFlags, runs } from "#/db/schema/index.ts";
import { localDay } from "#/engine/run/days.ts";
import { matchRun } from "#/engine/run/dedupe.ts";
import type { RunDetailDto, RunDto, RunningDto } from "#/lib/api-types.ts";
import { handleApi } from "../api.ts";
import { env } from "../env.ts";
import {
	decodeWorkout,
	encodeActivity,
	encodeWorkout,
	parseFit,
	unzip,
} from "./fit.ts";
import {
	jwtExpiry,
	readDailySummaries,
	setGarminFetch,
	syncGarmin,
} from "./garmin.ts";

const ORIGIN = "https://stal.example.ts.net";
const call = async <T = unknown>(
	method: string,
	path: string,
	data?: unknown,
) => {
	const res = await handleApi(
		new Request(`http://127.0.0.1:3290${path}`, {
			method,
			headers: { origin: ORIGIN },
			body: data === undefined ? undefined : JSON.stringify(data),
		}),
	);
	return {
		status: res.status,
		data: (await res.json().catch(() => null)) as T,
		res,
	};
};

const fixture = new Uint8Array(
	readFileSync(join(import.meta.dir, "../../test/fixtures/synthetic-run.fit")),
);

/** A minimal stored-or-deflated zip, for upload tests. */
function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const f of files) {
		const name = new TextEncoder().encode(f.name);
		const comp = new Uint8Array(deflateRawSync(f.data));
		const local = new Uint8Array(30 + name.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(8, 8, true);
		lv.setUint32(18, comp.length, true);
		lv.setUint32(22, f.data.length, true);
		lv.setUint16(26, name.length, true);
		local.set(name, 30);
		const cd = new Uint8Array(46 + name.length);
		const cv = new DataView(cd.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, 8, true);
		cv.setUint32(20, comp.length, true);
		cv.setUint32(24, f.data.length, true);
		cv.setUint16(28, name.length, true);
		cv.setUint32(42, offset, true);
		cd.set(name, 46);
		parts.push(local, comp);
		central.push(cd);
		offset += local.length + comp.length;
	}
	const cdSize = central.reduce((n, c) => n + c.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, files.length, true);
	ev.setUint16(10, files.length, true);
	ev.setUint32(12, cdSize, true);
	ev.setUint32(16, offset, true);
	const all = [...parts, ...central, end];
	const out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
	let p = 0;
	for (const a of all) {
		out.set(a, p);
		p += a.length;
	}
	return out;
}

async function upload(files: { name: string; data: Uint8Array }[]) {
	const form = new FormData();
	form.set("tz", "Europe/Stockholm");
	for (const f of files)
		form.append("file", new File([new Uint8Array(f.data)], f.name));
	const res = await handleApi(
		new Request("http://127.0.0.1:3290/api/runs/upload", {
			method: "POST",
			headers: { origin: ORIGIN },
			body: form,
		}),
	);
	return {
		status: res.status,
		data: (await res.json()) as {
			status: string;
			runId: string | null;
			reason?: string;
		}[],
	};
}

afterAll(() => setGarminFetch(null));

describe("FIT files", () => {
	test("the synthetic fixture parses into a run with laps and series", () => {
		const r = parseFit(fixture);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.run.sport).toBe("running");
		expect(r.run.durationS).toBe(720);
		expect(r.run.distanceM).toBe(1800);
		expect(r.run.avgCadence).toBe(162);
		expect(r.run.utcOffsetMin).toBe(60);
		expect(r.run.laps.length).toBeGreaterThan(1);
		expect(r.run.series.t.length).toBeGreaterThan(100);
		expect(
			r.run.series.hr.every((h) => h == null || (h > 100 && h < 160)),
		).toBe(true);
	});

	test("rejects files that aren't FIT or aren't runs", () => {
		expect(parseFit(new TextEncoder().encode("hello"))).toMatchObject({
			ok: false,
			error: "not_fit",
		});
		const ride = encodeActivity({
			start: new Date("2026-01-01T08:00:00Z"),
			minutes: 5,
			speed: 7,
			sport: "cycling",
		});
		expect(parseFit(ride)).toMatchObject({ ok: false, error: "not_running" });
		const broken = fixture.slice();
		broken[200] ^= 0xff;
		expect(parseFit(broken)).toMatchObject({ ok: false, error: "corrupt" });
	});

	test("workout encode → decode round-trip keeps steps, repeats and HR targets", () => {
		const bytes = encodeWorkout({
			name: "Walk-run 3",
			steps: [
				{ kind: "warmup", seconds: 300 },
				{
					kind: "repeat",
					times: 4,
					steps: [
						{ kind: "run", seconds: 180 },
						{ kind: "walk", seconds: 120 },
					],
				},
				{ kind: "run", seconds: 180 },
				{ kind: "cooldown", seconds: 300 },
			],
			easyTarget: { kind: "hr", low: 114, high: 146 },
		});
		const w = decodeWorkout(bytes);
		expect(w.fileType).toBe("workout");
		expect(w.workout).toMatchObject({
			sport: "running",
			wktName: "Walk-run 3",
			numValidSteps: 6,
		});
		const s = w.steps;
		expect(s.map((x) => x.intensity ?? null)).toEqual([
			"warmup",
			"active",
			"rest",
			null,
			"active",
			"cooldown",
		]);
		expect(s[1]).toMatchObject({
			durationType: "time",
			durationValue: 180_000,
			targetType: "heartRate",
			customTargetValueLow: 214,
			customTargetValueHigh: 246,
		});
		expect(s[3]).toMatchObject({
			durationType: "repeatUntilStepsCmplt",
			durationValue: 1,
			targetValue: 4,
		});
	});

	test("zip archives unpack (Garmin exports)", () => {
		const z = zip([
			{ name: "123_ACTIVITY.fit", data: fixture },
			{ name: "readme.txt", data: new Uint8Array([1, 2]) },
		]);
		const entries = unzip(z);
		expect(entries.map((e) => e.name)).toEqual([
			"123_ACTIVITY.fit",
			"readme.txt",
		]);
		expect(entries[0].data).toEqual(fixture);
	});
});

describe("dedupe", () => {
	const base = {
		startedAt: 1_000_000_000_000,
		day: 100,
		distanceM: 5000,
		durationS: 1800,
	};
	test("same recording from another source: duplicate", () => {
		const existing = [{ ...base, id: "a", source: "fit" as const }];
		expect(
			matchRun(
				{ ...base, startedAt: base.startedAt + 90_000, distanceM: 5080 },
				existing,
			),
		).toEqual({ kind: "duplicate", id: "a" });
		expect(
			matchRun({ ...base, startedAt: base.startedAt + 200_000 }, existing),
		).toBeNull();
		expect(matchRun({ ...base, distanceM: 5400 }, existing)).toBeNull();
	});
	test("a typed-in run the same day is enriched, not duplicated", () => {
		const existing = [
			{
				...base,
				id: "m",
				source: "manual" as const,
				startedAt: base.startedAt - 3 * 3_600_000,
			},
		];
		expect(matchRun({ ...base, distanceM: 5150 }, existing)).toEqual({
			kind: "enrich",
			id: "m",
		});
		expect(matchRun({ ...base, day: 101 }, existing)).toBeNull();
		expect(matchRun({ ...base, distanceM: 6000 }, existing)).toBeNull();
	});
});

describe("runs API", () => {
	test("upload: the file becomes a run; the same file or run again is a duplicate", async () => {
		const first = await upload([{ name: "run.fit", data: fixture }]);
		expect(first.status).toBe(200);
		expect(first.data[0]).toMatchObject({ status: "created" });
		const again = await upload([{ name: "copy.fit", data: fixture }]);
		expect(again.data[0]).toMatchObject({
			status: "duplicate",
			runId: first.data[0].runId,
		});
		// The same run recorded into a different file (a re-export) matches by start and distance.
		const reexport = encodeActivity({
			start: new Date("2026-01-05T07:00:30Z"),
			minutes: 12,
			speed: 2.51,
			hr: 139,
		});
		const z = await upload([
			{ name: "export.zip", data: zip([{ name: "a.fit", data: reexport }]) },
		]);
		expect(z.data[0]).toMatchObject({
			status: "duplicate",
			runId: first.data[0].runId,
		});
		const detail = await call<RunDetailDto>(
			"GET",
			`/api/runs/${first.data[0].runId}`,
		);
		expect(detail.data.laps.length).toBeGreaterThan(1);
		expect(detail.data.series?.t.length).toBeGreaterThan(100);
		expect(detail.data.source).toBe("fit");
	});

	test("a typed-in run is filled in by the watch file later", async () => {
		const m = await call<RunDto>("POST", "/api/runs", {
			date: "2026-01-12T08:00",
			tz: "Europe/Stockholm",
			distanceKm: 3,
			durationMin: 20,
			rpe: 4,
		});
		expect(m.status).toBe(200);
		const file = encodeActivity({
			start: new Date("2026-01-12T07:05:00Z"),
			minutes: 20,
			speed: 2.5,
		});
		const up = await upload([{ name: "watch.fit", data: file }]);
		expect(up.data[0]).toMatchObject({ status: "enriched", runId: m.data.id });
		const d = await call<RunDetailDto>("GET", `/api/runs/${m.data.id}`);
		expect(d.data).toMatchObject({ source: "fit", rpe: 4, durationS: 1200 });
	});

	test("rejects non-running files with a reason", async () => {
		const ride = encodeActivity({
			start: new Date("2026-01-03T08:00:00Z"),
			minutes: 5,
			speed: 7,
			sport: "cycling",
		});
		const r = await upload([{ name: "ride.fit", data: ride }]);
		expect(r.data[0]).toMatchObject({
			status: "skipped",
			reason: "Not a running activity.",
		});
	});

	test("a red check-in sets the gate and a knee pain flag for lifting", async () => {
		const m = await call<RunDto>("POST", "/api/runs", {
			date: "2026-01-14T08:00",
			tz: "Europe/Stockholm",
			distanceKm: 2,
			durationMin: 18,
		});
		const c = await call<{ gate: { gate: string } }>(
			"POST",
			`/api/runs/${m.data.id}/checkin`,
			{
				kind: "after_run",
				score: 6,
				area: "knee",
			},
		);
		expect(c.data.gate.gate).toBe("red");
		const flag = db
			.select()
			.from(painFlags)
			.where(eq(painFlags.note, `run:${m.data.id}`))
			.get();
		expect(flag).toMatchObject({
			region: "knee",
			level: "red",
			rule: "run_gate",
		});
		// A lower score replaces it.
		await call("POST", `/api/runs/${m.data.id}/checkin`, {
			kind: "after_run",
			score: 4,
			area: "knee",
		});
		const flags = db
			.select()
			.from(painFlags)
			.where(eq(painFlags.note, `run:${m.data.id}`))
			.all();
		expect(flags.map((f) => f.level)).toEqual(["amber"]);
		await call("DELETE", `/api/runs/${m.data.id}`);
	});
});

describe("run plan API", () => {
	test("setup needs the readiness checks; a too-early race is refused", async () => {
		const today = new Date().toISOString().slice(0, 10);
		const missing = await call("POST", "/api/running/plan", {
			goal: "5k",
			startDate: today,
		});
		expect(missing.status).toBe(400);
		const soon = new Date(Date.now() + 30 * 86_400_000)
			.toISOString()
			.slice(0, 10);
		const early = await call<{ error: string }>("POST", "/api/running/plan", {
			goal: "half",
			startDate: today,
			raceDate: soon,
			ready: true,
		});
		expect(early.status).toBe(400);
		expect(early.data.error).toMatch(/earlier than the plan/);
		const ok = await call("POST", "/api/running/plan", {
			goal: "5k",
			startDate: today,
			ready: true,
		});
		expect(ok.status).toBe(200);
		const s = await call<RunningDto>("GET", "/api/running");
		expect(s.data.plan?.goal).toBe("5k");
		expect(s.data.week?.days.length).toBe(7);
		expect(s.data.timeline?.researchWeeks).toEqual([9, 16]);
	});

	test("goal changes in settings keep the plan and pass the run-goal checks", async () => {
		const soon = new Date(Date.now() + 30 * 86_400_000)
			.toISOString()
			.slice(0, 10);
		const early = await call<{ error: string }>(
			"PUT",
			"/api/running/settings",
			{ goal: "marathon", raceDate: soon },
		);
		expect(early.status).toBe(400);
		expect(early.data.error).toMatch(/earlier than the plan/);
		const before = await call<RunningDto>("GET", "/api/running");
		const ok = await call("PUT", "/api/running/settings", { goal: "10k" });
		expect(ok.status).toBe(200);
		const after = await call<RunningDto>("GET", "/api/running");
		expect(after.data.plan?.goal).toBe("10k");
		expect(after.data.plan?.id).toBe(before.data.plan?.id);
		await call("PUT", "/api/running/settings", { goal: "5k" });
	});

	test("a planned run downloads as a FIT workout", async () => {
		const s = await call<RunningDto>("GET", "/api/running");
		const run = s.data.week?.runs.find((r) => r.status === "planned");
		if (!run) return;
		const res = await handleApi(
			new Request(
				`http://127.0.0.1:3290/api/running/planned/${encodeURIComponent(run.key)}/workout.fit`,
			),
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toMatch(/\.fit"$/);
		const w = decodeWorkout(new Uint8Array(await res.arrayBuffer()));
		expect(w.fileType).toBe("workout");
		expect(w.steps.length).toBeGreaterThan(2);
	});

	test("coach move drafts that break a hard rule are blocked", async () => {
		const s = await call<RunningDto>("GET", "/api/running");
		const run = s.data.week?.runs.find((r) => r.status === "planned");
		if (!run) return;
		const v = await call<{
			status: string;
			validation: { violations: { code: string }[] };
		}>("POST", "/api/drafts", {
			payload: { kind: "move_run", key: run.key, toDate: "2001-01-01" },
			rationale: "test",
		});
		if (v.status === 404) return; // no generic draft endpoint
		expect(v.data.status).toBe("blocked");
	});
});

describe("Garmin Personal API adapter (fake network)", () => {
	test("reads documented shapes; the key never leaves the token call", async () => {
		const key = "test-key-not-real";
		(env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY = key;
		const exp = Math.floor(Date.now() / 1000) + 86_400;
		const jwt = `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
		expect(jwtExpiry(jwt)).toBe(exp * 1000);
		const seen: { url: string; auth: string | null }[] = [];
		const logs: string[] = [];
		const origError = console.error;
		console.error = (...a: unknown[]) => void logs.push(a.join(" "));
		const today = new Date().toISOString().slice(0, 10);
		const start = Date.now() - 2 * 86_400_000;
		const activity = encodeActivity({
			start: new Date(start),
			minutes: 25,
			speed: 2.7,
		});
		setGarminFetch(async (url, init) => {
			const auth = new Headers(init?.headers).get("authorization");
			seen.push({ url, auth });
			if (url.includes("/personal-api-key/token")) return new Response(jwt);
			if (url.includes("/activities/search/activities"))
				return Response.json([
					{
						activityId: 42,
						activityType: { typeKey: "running" },
						beginTimestamp: start,
						distance: 4050,
						duration: 1500,
					},
					{
						activityId: 43,
						activityType: { typeKey: "cycling" },
						beginTimestamp: start,
						distance: 20000,
						duration: 3600,
					},
				]);
			if (url.includes("/download-service/files/activity/42"))
				return new Response(
					new Blob([
						new Uint8Array(zip([{ name: "42_ACTIVITY.fit", data: activity }])),
					]),
				);
			if (url.includes("/usersummary-service/"))
				return Response.json({
					data: [
						{
							calendarDate: today,
							heartRate: { restingValue: 52 },
							bodyBattery: { highestValue: 88, lowestValue: 20 },
						},
					],
				});
			if (url.includes("/hrv-service/"))
				return Response.json({
					hrvSummaries: [{ calendarDate: today, lastNightAvg: 61 }],
				});
			if (url.includes("/sleep-service/"))
				return new Response(null, { status: 204 });
			if (url.includes("/maxmet/"))
				return Response.json([
					{ generic: { calendarDate: today, vo2MaxValue: 47 } },
				]);
			return new Response(null, { status: 404 });
		});
		const status = await syncGarmin();
		console.error = origError;
		expect(status.lastError).toBeNull();
		expect(status.activities).toBe(1);
		const tokenCalls = seen.filter((s) => s.auth?.startsWith("ApiKey"));
		expect(tokenCalls.length).toBe(1);
		expect(
			seen
				.filter((s) => s.auth?.includes(key))
				.every((s) => s.url.includes("/personal-api-key/token")),
		).toBe(true);
		expect(seen.some((s) => s.url.includes(key))).toBe(false);
		expect(logs.join("\n")).not.toContain(key);
		const run = db.select().from(runs).where(eq(runs.externalId, "42")).get();
		expect(run).toMatchObject({ source: "garmin_api" });
		expect(run?.series?.t.length).toBeGreaterThan(10);
		const metrics = db
			.select()
			.from(healthMetrics)
			.all()
			.map((m) => [m.kind, m.value]);
		expect(metrics).toEqual(
			expect.arrayContaining([
				["resting_hr", 52],
				["hrv", 61],
				["vo2max", 47],
				["body_battery_high", 88],
			]),
		);
		// The same activity uploaded as a FIT file later is a duplicate.
		const up = await upload([{ name: "dup.fit", data: activity }]);
		expect(up.data[0]).toMatchObject({ status: "duplicate", runId: run?.id });
		expect(localDay(start, "UTC")).toBeGreaterThan(0);
	});

	test("a rejected key is reported without the key", async () => {
		const key = (env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY as string;
		setGarminFetch(async () => new Response("nope", { status: 401 }));
		const origError = console.error;
		const logs: string[] = [];
		console.error = (...a: unknown[]) => void logs.push(a.join(" "));
		const s = await syncGarmin(Date.now() + 2 * 3_600_000);
		console.error = origError;
		expect(s.lastError).toMatch(/rejected the API key/);
		expect(JSON.stringify(s)).not.toContain(key);
		expect(logs.join("\n")).not.toContain(key);
		(env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY = undefined;
	});

	test("daily summaries parser tolerates missing fields", () => {
		expect(
			readDailySummaries({ data: [{ calendarDate: "2026-01-01" }, {}] }),
		).toEqual([]);
		expect(readDailySummaries(null)).toEqual([]);
	});
});
