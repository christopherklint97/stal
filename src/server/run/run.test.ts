// Running on the server: FIT parse/encode, uploads with dedupe, check-ins and the pain gate,
// the Garmin adapter against a fake network.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { eq } from "drizzle-orm";
import FitParser from "fit-file-parser";
import { db } from "#/db/index.ts";
import { healthMetrics, painFlags, runs } from "#/db/schema/index.ts";
import { localDay } from "#/engine/run/days.ts";
import { matchRun } from "#/engine/run/dedupe.ts";
import type { RunDetailDto, RunDto, RunningDto } from "#/lib/api-types.ts";
import { asUser, createTestUser, headersFor } from "#/test/users.ts";
import { handleApi } from "../api.ts";
import { env } from "../env.ts";
import {
	decodeWorkout,
	encodeActivity,
	encodeWorkout,
	parseFit,
	unzip,
	ZipError,
} from "./fit.ts";
import { fitCrc } from "./fit-writer.ts";
import {
	jwtExpiry,
	readDailySummaries,
	setGarminFetch,
	syncGarmin,
} from "./garmin.ts";

// The owner (the Garmin key is theirs) and a second account.
const owner = createTestUser("run-owner", "owner");
const member = createTestUser("run-member");

const callAs = async <T = unknown>(
	user: typeof owner,
	method: string,
	path: string,
	data?: unknown,
) => {
	const res = await handleApi(
		new Request(`http://127.0.0.1:3290${path}`, {
			method,
			headers: headersFor(user),
			body: data === undefined ? undefined : JSON.stringify(data),
		}),
	);
	return {
		status: res.status,
		data: (await res.json().catch(() => null)) as T,
		res,
	};
};
const call = <T = unknown>(method: string, path: string, data?: unknown) =>
	callAs<T>(owner, method, path, data);

const fixture = new Uint8Array(
	readFileSync(join(import.meta.dir, "../../test/fixtures/synthetic-run.fit")),
);

/** A minimal stored-or-deflated zip, for upload tests. */
function zip(
	files: { name: string; data: Uint8Array; declared?: number }[],
): Uint8Array {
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
		lv.setUint32(22, f.declared ?? f.data.length, true);
		lv.setUint16(26, name.length, true);
		local.set(name, 30);
		const cd = new Uint8Array(46 + name.length);
		const cv = new DataView(cd.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, 8, true);
		cv.setUint32(20, comp.length, true);
		cv.setUint32(24, f.declared ?? f.data.length, true);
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

type UploadResult = {
	file: string;
	status: string;
	runId: string | null;
	reason?: string;
};

async function upload(
	files: { name: string; data: Uint8Array }[],
	user = owner,
) {
	const form = new FormData();
	form.set("tz", "Europe/Stockholm");
	for (const f of files)
		form.append("file", new File([new Uint8Array(f.data)], f.name));
	const res = await handleApi(
		new Request("http://127.0.0.1:3290/api/runs/upload", {
			method: "POST",
			headers: headersFor(user),
			body: form,
		}),
	);
	const body = await res.json();
	return {
		status: res.status,
		data: body as UploadResult[],
		body: body as { error?: string; results?: UploadResult[] },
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
			wkt_name: "Walk-run 3",
			num_valid_steps: 6,
		});
		const s = w.steps;
		expect(s.map((x) => x.message_index)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(s.map((x) => x.intensity ?? null)).toEqual([
			"warmup",
			"active",
			"rest",
			null,
			"active",
			"cooldown",
		]);
		expect(s[1]).toMatchObject({
			duration_type: "time",
			duration_value: 180_000,
			target_type: "heart_rate",
			custom_target_value_low: 214,
			custom_target_value_high: 246,
		});
		expect(s[3]).toMatchObject({
			duration_type: "repeat_until_steps_cmplt",
			duration_value: 1,
			target_value: 4,
		});
	});

	test("the workout file is valid FIT for an independent decoder (header, CRCs)", () => {
		const bytes = encodeWorkout({
			name: "A long workout name that is cut",
			steps: [{ kind: "run", seconds: 600 }],
			easyTarget: { kind: "open" },
		});
		const view = new DataView(bytes.buffer, bytes.byteOffset);
		expect(bytes[0]).toBe(14);
		expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe(".FIT");
		expect(view.getUint32(4, true)).toBe(bytes.length - 16);
		expect(view.getUint16(12, true)).toBe(fitCrc(bytes.subarray(0, 12)));
		// A file followed by its own CRC checks to zero.
		expect(fitCrc(bytes)).toBe(0);
		// CRC-16/ARC check value.
		expect(fitCrc(new TextEncoder().encode("123456789"))).toBe(0xbb3d);
		let decoded: Record<string, unknown[]> | null = null;
		new FitParser({ force: false, mode: "list" }).parse(
			Buffer.from(bytes),
			(err, data) => {
				expect(err).toBeFalsy();
				decoded = (data as unknown as { messages: Record<string, unknown[]> })
					.messages;
			},
		);
		const m = decoded as unknown as Record<string, Record<string, unknown>[]>;
		expect(m.file_id[0]).toMatchObject({ type: "workout" });
		expect(m.workout[0].wkt_name).toBe("A long workout ");
		expect(m.workout_step).toHaveLength(1);
		expect(m.workout_step[0]).toMatchObject({
			duration_type: "time",
			duration_value: 600_000,
			target_type: "open",
		});
	});

	test("zip archives unpack (Garmin exports); only .fit entries come out", () => {
		const z = zip([
			{ name: "123_ACTIVITY.fit", data: fixture },
			{ name: "readme.txt", data: new Uint8Array([1, 2]) },
			{ name: "sub/456_ACTIVITY.FIT", data: fixture },
		]);
		const entries = unzip(z);
		expect(entries.map((e) => e.name)).toEqual([
			"123_ACTIVITY.fit",
			"sub/456_ACTIVITY.FIT",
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

describe("upload hardening", () => {
	const zipCode = (z: Uint8Array, limits?: Parameters<typeof unzip>[1]) => {
		try {
			unzip(z, limits);
			return null;
		} catch (e) {
			return e instanceof ZipError ? e.code : "other";
		}
	};
	const post = (body: BodyInit, headers: Record<string, string> = {}) =>
		handleApi(
			new Request("http://127.0.0.1:3290/api/runs/upload", {
				method: "POST",
				headers: headersFor(owner, headers),
				body,
			}),
		);

	test("zip entry names can't escape: traversal, absolute and drive paths", () => {
		for (const name of [
			"../x.fit",
			"a/../../x.fit",
			"..\\x.fit",
			"/abs.fit",
			"\\abs.fit",
			"C:\\x.fit",
			"c:x.fit",
			"bad\0.fit",
		])
			expect(zipCode(zip([{ name, data: fixture }]))).toBe("unsafe_name");
		// "..name" is a plain file name, not a parent reference.
		expect(zipCode(zip([{ name: "..run.fit", data: fixture }]))).toBeNull();
	});

	test("zip limits: entries, FIT files, declared and actual unpacked size", () => {
		const tiny = new Uint8Array([1]);
		expect(
			zipCode(
				zip(
					Array.from({ length: 1001 }, (_, i) => ({
						name: `${i}.txt`,
						data: tiny,
					})),
				),
			),
		).toBe("too_many");
		expect(
			zipCode(
				zip(
					Array.from({ length: 101 }, (_, i) => ({
						name: `${i}.fit`,
						data: tiny,
					})),
				),
			),
		).toBe("too_many");
		// Declared sizes over the total are refused before anything is inflated.
		expect(
			zipCode(zip([{ name: "a.fit", data: tiny, declared: 65 * 1024 * 1024 }])),
		).toBe("too_large");
		expect(
			zipCode(
				zip([
					{ name: "a.fit", data: fixture },
					{ name: "b.fit", data: fixture },
				]),
				{ maxTotal: fixture.length + 10 },
			),
		).toBe("too_large");
		// A bomb that lies about its size: inflation stops just past the declared size.
		const bomb = zip([
			{
				name: "bomb.fit",
				data: new Uint8Array(32 * 1024 * 1024),
				declared: 1000,
			},
		]);
		expect(bomb.length).toBeLessThan(100_000);
		expect(zipCode(bomb)).toBe("too_large");
		// Shorter than declared is damage, not a bomb.
		expect(
			zipCode(
				zip([{ name: "a.fit", data: fixture, declared: fixture.length + 5 }]),
			),
		).toBe("corrupt");
	});

	test("damaged zips fail cleanly", () => {
		const z = zip([{ name: "a.fit", data: fixture }]);
		expect(zipCode(z.slice(0, 40))).toBe("not_zip");
		const badOffset = z.slice();
		const eocd = badOffset.length - 22;
		new DataView(badOffset.buffer).setUint32(eocd + 16, 0x7fff_ffff, true);
		expect(zipCode(badOffset)).toBe("corrupt");
		const garbled = z.slice();
		for (let i = 40; i < 200; i++) garbled[i] ^= 0x5a;
		expect(["corrupt", "too_large"]).toContain(zipCode(garbled) ?? "");
	});

	test("requests over 25 MB are refused, with or without an honest Content-Length", async () => {
		const declared = await post("x", {
			"content-length": String(26 * 1024 * 1024),
		});
		expect(declared.status).toBe(413);
		const chunk = new Uint8Array(1024 * 1024);
		let sent = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(c) {
				if (sent++ >= 30) c.close();
				else c.enqueue(chunk);
			},
		});
		const streamed = await handleApi(
			new Request("http://127.0.0.1:3290/api/runs/upload", {
				method: "POST",
				headers: headersFor(owner, {
					"content-type": "multipart/form-data; boundary=x",
				}),
				body: stream,
				duplex: "half",
			} as RequestInit),
		);
		expect(streamed.status).toBe(413);
		expect(sent).toBeLessThan(30);
	});

	test("bad requests are 4xx: not multipart, no files, too many files", async () => {
		expect(
			(await post("{}", { "content-type": "application/json" })).status,
		).toBe(400);
		const empty = new FormData();
		empty.set("tz", "UTC");
		expect((await post(empty)).status).toBe(400);
		const many = new FormData();
		many.set("tz", "UTC");
		for (let i = 0; i < 51; i++)
			many.append("file", new File([fixture], `${i}.fit`));
		expect((await post(many)).status).toBe(400);
	});

	test("unreadable uploads are a 422 listing every file; the server carries on", async () => {
		const broken = fixture.slice();
		broken[200] ^= 0xff;
		const bad = await upload([
			{ name: "notes.fit", data: new TextEncoder().encode("hello") },
			{ name: "broken.fit", data: broken },
			{
				name: "evil.zip",
				data: zip([{ name: "../../etc/x.fit", data: fixture }]),
			},
			{
				name: "bomb.zip",
				data: zip([
					{
						name: "b.fit",
						data: new Uint8Array(8 * 1024 * 1024),
						declared: 100,
					},
				]),
			},
			{
				name: "cut.zip",
				data: zip([{ name: "a.fit", data: fixture }]).slice(0, 60),
			},
		]);
		expect(bad.status).toBe(422);
		expect(bad.body.error).toBeTruthy();
		const reasons = bad.body.results?.map((r) => [r.file, r.status, r.reason]);
		expect(reasons).toHaveLength(5);
		expect(bad.body.results?.every((r) => r.status === "error")).toBe(true);
		expect(reasons?.[2][2]).toMatch(/unsafe file path/);
		expect(reasons?.[3][2]).toMatch(/more data than allowed/);
		// A mixed batch is fine: the good file counts, the bad one is listed.
		const mixed = await upload([
			{ name: "notes.fit", data: new TextEncoder().encode("hello") },
			{
				name: "good.fit",
				data: encodeActivity({
					start: new Date("2025-06-01T06:00:00Z"),
					minutes: 20,
					speed: 2.6,
				}),
			},
		]);
		expect(mixed.status).toBe(200);
		expect(mixed.data.map((r) => r.status)).toEqual(["error", "created"]);
		// A zip with no FIT files is skipped, not an error.
		const none = await upload([
			{
				name: "x.zip",
				data: zip([{ name: "readme.txt", data: new Uint8Array([1]) }]),
			},
		]);
		expect(none.status).toBe(200);
		expect(none.data[0].status).toBe("skipped");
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

describe("two users", () => {
	test("runs, files, check-ins and plans are per user; another user's id is a plain 404", async () => {
		const mine = await call<RunDto>("POST", "/api/runs", {
			date: "2026-02-03T08:00",
			tz: "Europe/Stockholm",
			distanceKm: 3,
			durationMin: 20,
		});
		expect(mine.status).toBe(200);
		const missing = crypto.randomUUID();
		const asMember = (method: string, path: string, data?: unknown) =>
			callAs(member, method, path, data);
		for (const [method, path, data] of [
			["GET", "/api/runs/:id"],
			["PATCH", "/api/runs/:id", { notes: "mine now" }],
			["DELETE", "/api/runs/:id"],
			["POST", "/api/runs/:id/checkin", { kind: "after_run", score: 8 }],
			["GET", "/api/runs/:id/file"],
		] as [string, string, unknown?][]) {
			const theirs = await asMember(
				method,
				path.replace(":id", mine.data.id),
				data,
			);
			const none = await asMember(method, path.replace(":id", missing), data);
			expect([method, path, theirs.status]).toEqual([method, path, 404]);
			expect(theirs.data).toEqual(none.data);
		}
		// Nothing of the owner's shows up in the member's lists or plan.
		const list = await asMember("GET", "/api/runs");
		expect(JSON.stringify(list.data)).not.toContain(mine.data.id);
		const running = await asMember("GET", "/api/running");
		expect((running.data as RunningDto).plan ?? null).toBeNull();
		// The owner's run is untouched.
		const still = await call<RunDetailDto>("GET", `/api/runs/${mine.data.id}`);
		expect(still.data.notes).toBe("");
		expect(still.data.checkins).toEqual([]);
		await call("DELETE", `/api/runs/${mine.data.id}`);
	});

	test("FIT dedupe is per user: the same file is new for another account", async () => {
		const a = await upload([{ name: "run.fit", data: fixture }]);
		expect(a.data[0].status).toMatch(/created|duplicate/);
		const b = await upload([{ name: "run.fit", data: fixture }], member);
		expect(b.data[0]).toMatchObject({ status: "created" });
		expect(b.data[0].runId).not.toBe(a.data[0].runId);
		const again = await upload([{ name: "x.fit", data: fixture }], member);
		expect(again.data[0]).toMatchObject({
			status: "duplicate",
			runId: b.data[0].runId,
		});
		const theirs = db
			.select()
			.from(runs)
			.where(eq(runs.id, b.data[0].runId as string))
			.get();
		expect(theirs?.userId).toBe(member.id);
		await callAs(member, "DELETE", `/api/runs/${b.data[0].runId}`);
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
				{ headers: headersFor(owner) },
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
		const status = await asUser(owner, () => syncGarmin());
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

	test("Garmin is the owner's: a member sees it as not configured, with none of the owner's data", async () => {
		let fetched = 0;
		setGarminFetch(async () => {
			fetched++;
			return new Response(null, { status: 500 });
		});
		const info = await callAs<{
			status: { configured: boolean; activities: number; metrics: number };
			health: { latest: unknown }[];
		}>(member, "GET", "/api/garmin");
		expect(info.status).toBe(200);
		expect(info.data.status).toMatchObject({
			configured: false,
			lastAttemptAt: null,
			lastSuccessAt: null,
			activities: 0,
			metrics: 0,
		});
		expect(info.data.health.every((h) => h.latest === null)).toBe(true);
		const sync = await callAs<{ status: { configured: boolean } }>(
			member,
			"POST",
			"/api/garmin/sync",
		);
		expect(sync.data.status.configured).toBe(false);
		expect(fetched).toBe(0);
		const coach = await callAs<{ garminData: boolean }>(
			member,
			"GET",
			"/api/coach",
		);
		expect(coach.data.garminData).toBe(false);
		// The imported run and metrics belong to the owner.
		const run = db.select().from(runs).where(eq(runs.externalId, "42")).get();
		expect(run?.userId).toBe(owner.id);
		const metricOwners = new Set(
			db
				.select()
				.from(healthMetrics)
				.all()
				.map((m) => m.userId),
		);
		// Other test files share this database, so only these two users count.
		expect(metricOwners.has(owner.id)).toBe(true);
		expect(metricOwners.has(member.id)).toBe(false);
		const own = await call<{ status: { configured: boolean } }>(
			"GET",
			"/api/garmin",
		);
		expect(own.data.status.configured).toBe(true);
	});

	test("a rejected key is reported without the key", async () => {
		const key = (env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY as string;
		setGarminFetch(async () => new Response("nope", { status: 401 }));
		const origError = console.error;
		const logs: string[] = [];
		console.error = (...a: unknown[]) => void logs.push(a.join(" "));
		const s = await asUser(owner, () => syncGarmin(Date.now() + 2 * 3_600_000));
		console.error = origError;
		expect(s.lastError).toMatch(/rejected the API key/);
		expect(JSON.stringify(s)).not.toContain(key);
		expect(logs.join("\n")).not.toContain(key);
		(env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY = undefined;
	});

	test("a hostile or broken Garmin never gets the key or token into logs, errors or API responses", async () => {
		const key = "secret-key-ABC123";
		(env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY = key;
		const exp = Math.floor(Date.now() / 1000) + 86_400;
		const jwt = `h.${Buffer.from(JSON.stringify({ exp, sub: "secret-token-XYZ" })).toString("base64url")}.s`;
		const secrets = [key, jwt, "secret-token-XYZ"];
		const logs: string[] = [];
		const methods = ["log", "info", "warn", "error", "debug"] as const;
		const orig = methods.map((m) => console[m]);
		for (const m of methods)
			console[m] = (...a: unknown[]) =>
				void logs.push(
					a
						.map((x) =>
							x instanceof Error ? `${x.message} ${x.stack}` : String(x),
						)
						.join(" "),
				);
		const tokenUrls: string[] = [];
		const echo = (init?: RequestInit) =>
			`${new Headers(init?.headers).get("authorization")} ${key} ${jwt}`;
		const scenarios: [string, Parameters<typeof setGarminFetch>[0]][] = [
			[
				"token endpoint error echoing the key",
				async (_url, init) => new Response(echo(init), { status: 500 }),
			],
			[
				"malformed JSON token containing the key",
				async () => new Response(`{"token": "${key}`),
			],
			[
				"data call error echoing the token",
				async (url, init) =>
					url.includes("/personal-api-key/token")
						? new Response(jwt)
						: new Response(echo(init), { status: 500 }),
			],
			[
				"network error quoting the headers",
				async (url, init) => {
					if (url.includes("/personal-api-key/token")) return new Response(jwt);
					throw new Error(`connect failed: ${echo(init)}`);
				},
			],
			[
				"token rejected on every data call",
				async (url) =>
					url.includes("/personal-api-key/token")
						? new Response(jwt)
						: new Response(jwt, { status: 401 }),
			],
		];
		try {
			for (const [name, fake] of scenarios) {
				setGarminFetch(async (url, init) => {
					if (url.includes("/personal-api-key/token")) tokenUrls.push(url);
					return (fake as NonNullable<typeof fake>)(url, init);
				});
				const status = await asUser(owner, () => syncGarmin());
				expect([name, status.lastError]).toEqual([name, expect.any(String)]);
				const sync = await call("POST", "/api/garmin/sync");
				const get = await call("GET", "/api/garmin");
				for (const text of [
					JSON.stringify(status),
					JSON.stringify(sync.data),
					JSON.stringify(get.data),
					logs.join("\n"),
				])
					for (const secret of secrets)
						expect([name, text.includes(secret)]).toEqual([name, false]);
			}
		} finally {
			methods.forEach((m, i) => {
				console[m] = orig[i];
			});
			(env as { GARMIN_API_KEY?: string }).GARMIN_API_KEY = undefined;
		}
		expect(logs.length).toBeGreaterThan(0);
		// The token URL carries no key and no query string; the key travels only in a header.
		expect(tokenUrls.length).toBeGreaterThan(0);
		for (const u of tokenUrls) {
			expect(u).not.toContain(key);
			expect(new URL(u).search).toBe("");
		}
	});

	test("daily summaries parser tolerates missing fields", () => {
		expect(
			readDailySummaries({ data: [{ calendarDate: "2026-01-01" }, {}] }),
		).toEqual([]);
		expect(readDailySummaries(null)).toEqual([]);
	});
});
