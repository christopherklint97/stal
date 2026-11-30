// Logged runs: typed in, uploaded as FIT (single files or zips), or pulled from Garmin. One run
// is one row whatever the source (engine/run/dedupe.ts); pain check-ins hang off the run.
import { createHash } from "node:crypto";
import { and, desc, eq, gte, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { db } from "#/db/index.ts";
import {
	fitFiles,
	painCheckins,
	painFlags,
	runs,
	sessions,
} from "#/db/schema/index.ts";
import { AMBER_FLAG_DAYS, RED_FLAG_DAYS } from "#/engine/red-flags.ts";
import { localDay } from "#/engine/run/days.ts";
import { type MatchRun, matchRun } from "#/engine/run/dedupe.ts";
import {
	type Gate,
	PAIN_AREAS,
	type PainArea,
	regionOfArea,
} from "#/engine/run/pain-gate.ts";
import type { RunCheckinDto, RunDetailDto, RunDto } from "#/lib/api-types.ts";
import { mine, mineAnd, owned, uid } from "../context.ts";
import { goalOf } from "../goal.ts";
import { HttpError, json } from "../http.ts";
import {
	isZip,
	type ParsedRun,
	parseFit,
	unzip,
	ZIP_LIMITS,
	ZipError,
	type ZipErrorCode,
} from "./fit.ts";

const DAY = 86_400_000;
/** Whole multipart request, as sent (compressed zips count at their compressed size). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** Files in one request; .fit entries per zip are capped by ZIP_LIMITS.maxFits. */
export const MAX_FILES = 50;
/** Uncompressed FIT bytes accepted from one request, across all files and zips. */
export const MAX_UNPACKED_BYTES = ZIP_LIMITS.maxTotal;

/** The current user's time zone: their latest logged session's or run's, else their health answers', else UTC. */
export function userTz(): string {
	const s = db
		.select({ tz: sessions.tz, at: sessions.startedAt })
		.from(sessions)
		.where(mine(sessions))
		.orderBy(desc(sessions.startedAt))
		.limit(1)
		.get();
	const r = db
		.select({ tz: runs.tz, at: runs.startedAt })
		.from(runs)
		.where(mineAnd(runs, isNull(runs.deletedAt)))
		.orderBy(desc(runs.startedAt))
		.limit(1)
		.get();
	const latest = [s, r]
		.filter((x): x is { tz: string; at: number } => Boolean(x))
		.sort((a, b) => b.at - a.at)[0];
	// Before anything is logged: the time zone from her Health & energy answers, if any.
	return latest?.tz ?? goalOf().health?.tz ?? "UTC";
}

export const validTz = (tz: string | null | undefined): string => {
	if (!tz) return userTz();
	try {
		new Intl.DateTimeFormat("en", { timeZone: tz });
		return tz;
	} catch {
		return userTz();
	}
};

type RunRow = typeof runs.$inferSelect;
type CheckinRow = typeof painCheckins.$inferSelect;

export const dayOfRun = (r: Pick<RunRow, "startedAt" | "tz">) =>
	localDay(r.startedAt, r.tz);

function checkinDto(c: CheckinRow): RunCheckinDto {
	return {
		kind: c.kind as RunCheckinDto["kind"],
		score: c.score,
		area: (c.area as PainArea | null) ?? null,
		limp: c.limp,
		swelling: c.swelling,
		note: c.note,
		at: c.createdAt,
	};
}

export function toRunDto(
	r: RunRow,
	checkins: readonly CheckinRow[] = [],
): RunDto {
	return {
		id: r.id,
		source: r.source as RunDto["source"],
		startedAt: r.startedAt,
		tz: r.tz,
		day: dayOfRun(r),
		title: r.title,
		plannedKey: r.plannedKey,
		distanceM: r.distanceM,
		durationS: r.durationS,
		movingS: r.movingS,
		avgHr: r.avgHr,
		maxHr: r.maxHr,
		avgCadence: r.avgCadence,
		rpe: r.rpe,
		elevationGainM: r.elevationGainM,
		hasFile: r.fitFileId != null,
		checkins: checkins.filter((c) => c.runId === r.id).map(checkinDto),
	};
}

/** Every logged run, oldest first, with its check-ins (what the plan replays). */
export function allRuns(): RunDto[] {
	const rows = db
		.select()
		.from(runs)
		.where(mineAnd(runs, isNull(runs.deletedAt)))
		.orderBy(runs.startedAt)
		.all();
	const checks = db.select().from(painCheckins).where(mine(painCheckins)).all();
	return rows.map((r) => toRunDto(r, checks));
}

/** One of the current user's runs; anyone else's id is a plain 404. */
export function runRow(id: string): RunRow {
	const r = db
		.select()
		.from(runs)
		.where(and(owned(runs, id), isNull(runs.deletedAt)))
		.get();
	if (!r) throw new HttpError(404, "not found");
	return r;
}

export function runDetail(id: string): Omit<RunDetailDto, "gate" | "spike"> {
	const r = runRow(id);
	const checks = db
		.select()
		.from(painCheckins)
		.where(mineAnd(painCheckins, eq(painCheckins.runId, id)))
		.all();
	return {
		...toRunDto(r, checks),
		laps: r.laps ?? [],
		series: r.series ?? null,
		notes: r.notes,
	};
}

// --- manual entry ------------------------------------------------------------------------

export const manualRunInput = z.object({
	/** Local start, "YYYY-MM-DDTHH:mm" in `tz`. */
	date: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/),
	tz: z.string().max(64).optional(),
	distanceKm: z.number().min(0).max(300).nullable().default(null),
	durationMin: z
		.number()
		.min(1)
		.max(24 * 60),
	avgHr: z.number().int().min(30).max(240).nullable().default(null),
	avgCadence: z.number().int().min(60).max(260).nullable().default(null),
	rpe: z.number().int().min(1).max(10).nullable().default(null),
	plannedKey: z.string().max(32).nullable().default(null),
	title: z.string().max(80).default(""),
	notes: z.string().max(2000).default(""),
});

/** Epoch ms of a local wall-clock time in a time zone. */
export function localToUtc(local: string, tz: string): number {
	const [d, t = "12:00"] = local.split("T");
	const guess = Date.parse(`${d}T${t}:00Z`);
	// The zone's offset at that instant (two passes cover DST edges).
	const offset = (at: number) => {
		const parts = new Intl.DateTimeFormat("en-CA", {
			timeZone: tz,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		}).formatToParts(new Date(at));
		const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "00";
		const asUtc = Date.parse(
			`${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}Z`,
		);
		return asUtc - at;
	};
	const first = guess - offset(guess);
	return guess - offset(first);
}

export function createManualRun(input: z.infer<typeof manualRunInput>): RunDto {
	const tz = validTz(input.tz);
	const startedAt = localToUtc(input.date, tz);
	if (startedAt > Date.now() + DAY)
		throw new HttpError(400, "date is in the future");
	const row = db
		.insert(runs)
		.values({
			id: crypto.randomUUID(),
			userId: uid(),
			source: "manual",
			startedAt,
			tz,
			title: input.title,
			plannedKey: input.plannedKey,
			distanceM:
				input.distanceKm == null ? null : Math.round(input.distanceKm * 1000),
			durationS: Math.round(input.durationMin * 60),
			avgHr: input.avgHr,
			avgCadence: input.avgCadence,
			rpe: input.rpe,
			notes: input.notes,
		})
		.returning()
		.get();
	return toRunDto(row);
}

export const runPatch = z
	.object({
		rpe: z.number().int().min(1).max(10).nullable(),
		notes: z.string().max(2000),
		title: z.string().max(80),
		distanceKm: z.number().min(0).max(300).nullable(),
		durationMin: z
			.number()
			.min(1)
			.max(24 * 60),
		avgHr: z.number().int().min(30).max(240).nullable(),
		avgCadence: z.number().int().min(60).max(260).nullable(),
	})
	.partial();

export function updateRun(id: string, patch: z.infer<typeof runPatch>): RunDto {
	const r = runRow(id);
	const set: Partial<RunRow> = { updatedAt: Date.now() };
	if (patch.rpe !== undefined) set.rpe = patch.rpe;
	if (patch.notes !== undefined) set.notes = patch.notes;
	if (patch.title !== undefined) set.title = patch.title;
	// Measured values from a file stay as recorded; typed-in runs can be corrected.
	if (r.source === "manual") {
		if (patch.distanceKm !== undefined)
			set.distanceM =
				patch.distanceKm == null ? null : Math.round(patch.distanceKm * 1000);
		if (patch.durationMin !== undefined)
			set.durationS = Math.round(patch.durationMin * 60);
		if (patch.avgHr !== undefined) set.avgHr = patch.avgHr;
		if (patch.avgCadence !== undefined) set.avgCadence = patch.avgCadence;
	}
	db.update(runs).set(set).where(owned(runs, id)).run();
	return toRunDto(runRow(id));
}

export function deleteRun(id: string): void {
	runRow(id);
	db.transaction((tx) => {
		tx.update(runs).set({ deletedAt: Date.now() }).where(owned(runs, id)).run();
		tx.update(painFlags)
			.set({ clearedAt: Date.now() })
			.where(
				mineAnd(
					painFlags,
					eq(painFlags.note, flagNote(id)),
					isNull(painFlags.clearedAt),
				),
			)
			.run();
	});
}

// --- device recordings: FIT uploads and Garmin pulls ---------------------------------------

export type IngestResult = {
	file: string;
	status: "created" | "enriched" | "duplicate" | "skipped" | "error";
	runId: string | null;
	reason?: string;
};

function existingNear(startedAt: number): MatchRun[] {
	return db
		.select()
		.from(runs)
		.where(
			mineAnd(
				runs,
				isNull(runs.deletedAt),
				gte(runs.startedAt, startedAt - 2 * DAY),
				lt(runs.startedAt, startedAt + 2 * DAY),
			),
		)
		.all()
		.map((r) => ({
			id: r.id,
			source: r.source as MatchRun["source"],
			startedAt: r.startedAt,
			day: dayOfRun(r),
			distanceM: r.distanceM,
			durationS: r.durationS,
		}));
}

/** Store a parsed device recording as a run, unless it's already logged. */
export function ingestRun(
	parsed: ParsedRun,
	opts: {
		source: "fit" | "garmin_api";
		tz: string;
		fitFileId?: string | null;
		externalId?: string | null;
		title?: string;
	},
): { status: "created" | "enriched" | "duplicate"; runId: string } {
	const day = localDay(parsed.startedAt, opts.tz);
	const match = matchRun(
		{
			startedAt: parsed.startedAt,
			day,
			distanceM: parsed.distanceM,
			durationS: parsed.durationS,
		},
		existingNear(parsed.startedAt),
	);
	if (match?.kind === "duplicate") {
		// Fill in what the earlier copy lacks (a Garmin pull without the series, a file id).
		const r = runRow(match.id);
		const set: Partial<RunRow> = {};
		if (!r.series && parsed.series.t.length) set.series = parsed.series;
		if (!r.laps?.length && parsed.laps.length) set.laps = parsed.laps;
		if (!r.fitFileId && opts.fitFileId) set.fitFileId = opts.fitFileId;
		if (!r.externalId && opts.externalId) set.externalId = opts.externalId;
		if (Object.keys(set).length)
			db.update(runs)
				.set({ ...set, updatedAt: Date.now() })
				.where(owned(runs, r.id))
				.run();
		return { status: "duplicate", runId: match.id };
	}
	const measured = {
		startedAt: parsed.startedAt,
		distanceM: parsed.distanceM,
		durationS: parsed.durationS,
		movingS: parsed.movingS,
		avgHr: parsed.avgHr,
		maxHr: parsed.maxHr,
		avgCadence: parsed.avgCadence,
		elevationGainM: parsed.elevationGainM,
		laps: parsed.laps,
		series: parsed.series.t.length ? parsed.series : null,
		fitFileId: opts.fitFileId ?? null,
		externalId: opts.externalId ?? null,
		updatedAt: Date.now(),
	};
	if (match?.kind === "enrich") {
		// The typed-in run keeps its id, RPE, notes and check-ins; the watch fills the numbers.
		db.update(runs)
			.set({ ...measured, source: opts.source })
			.where(owned(runs, match.id))
			.run();
		return { status: "enriched", runId: match.id };
	}
	const row = db
		.insert(runs)
		.values({
			id: crypto.randomUUID(),
			userId: uid(),
			source: opts.source,
			tz: opts.tz,
			title: opts.title ?? "",
			...measured,
		})
		.returning()
		.get();
	return { status: "created", runId: row.id };
}

const PARSE_REASON: Record<string, string> = {
	not_fit: "Not a FIT file.",
	corrupt: "The file is damaged (checksum failed).",
	no_session: "No activity summary in the file.",
	not_running: "Not a running activity.",
};

/** Store one FIT file (deduped by content, per user) and turn it into a run. */
export function ingestFit(
	name: string,
	bytes: Uint8Array,
	tz: string,
	source: "fit" | "garmin_api" = "fit",
	externalId: string | null = null,
	title = "",
): IngestResult {
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const seen = db
		.select()
		.from(fitFiles)
		.where(mineAnd(fitFiles, eq(fitFiles.sha256, sha256)))
		.get();
	if (seen)
		return {
			file: name,
			status: "duplicate",
			runId: seen.runId,
			reason: "This file was uploaded before.",
		};
	const parsed = parseFit(bytes);
	// Unreadable files aren't kept; there is nothing to re-parse later.
	if (!parsed.ok && (parsed.error === "not_fit" || parsed.error === "corrupt"))
		return {
			file: name,
			status: "error",
			runId: null,
			reason: PARSE_REASON[parsed.error],
		};
	const fileId = crypto.randomUUID();
	return db.transaction((tx) => {
		tx.insert(fitFiles)
			.values({
				id: fileId,
				userId: uid(),
				sha256,
				filename: name.slice(0, 200),
				size: bytes.byteLength,
				data: Buffer.from(bytes),
				source,
				parsedAt: Date.now(),
				error: parsed.ok ? null : parsed.error,
			})
			.run();
		if (!parsed.ok)
			return {
				file: name,
				status: parsed.error === "not_running" ? "skipped" : "error",
				runId: null,
				reason: PARSE_REASON[parsed.error] ?? parsed.error,
			} satisfies IngestResult;
		const res = ingestRun(parsed.run, {
			source,
			tz,
			fitFileId: fileId,
			externalId,
			title,
		});
		tx.update(fitFiles)
			.set({ runId: res.runId })
			.where(owned(fitFiles, fileId))
			.run();
		return {
			file: name,
			status: res.status,
			runId: res.runId,
		} satisfies IngestResult;
	});
}

const ZIP_REASON: Record<ZipErrorCode, string> = {
	not_zip: "Couldn't read the zip file.",
	corrupt: "The zip file is damaged.",
	unsafe_name: "The zip contains an unsafe file path.",
	too_many: `The zip has too many files (at most ${ZIP_LIMITS.maxFits} FIT files).`,
	too_large: "The zip unpacks to more data than allowed.",
	unsupported: "This kind of zip isn't supported (encrypted or ZIP64).",
};

/** Read the body without trusting Content-Length: stop at `max` bytes. */
async function readCapped(
	request: Request,
	max: number,
): Promise<Uint8Array<ArrayBuffer>> {
	const declared = Number(request.headers.get("content-length") ?? 0);
	if (declared > max) throw new HttpError(413, "upload too large (25 MB max)");
	if (!request.body) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	const reader = request.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel().catch(() => {});
			throw new HttpError(413, "upload too large (25 MB max)");
		}
		chunks.push(value);
	}
	const out = new Uint8Array(size);
	let p = 0;
	for (const c of chunks) {
		out.set(c, p);
		p += c.byteLength;
	}
	return out;
}

const accepted = (r: IngestResult) =>
	r.status === "created" || r.status === "enriched" || r.status === "duplicate";

/**
 * Multipart upload: any number of .fit files or zips of them. Request size, file count, zip
 * entries and unpacked bytes are all capped. Per-file problems come back per file; if nothing
 * in the request could be read at all, the answer is a 422 that still lists every file.
 */
export async function uploadFiles(request: Request): Promise<Response> {
	const raw = await readCapped(request, MAX_UPLOAD_BYTES);
	let form: FormData;
	try {
		form = await new Response(raw, {
			headers: {
				"content-type": request.headers.get("content-type") ?? "",
			},
		}).formData();
	} catch {
		throw new HttpError(400, "expected multipart form data");
	}
	const tz = validTz(String(form.get("tz") ?? ""));
	const files = form.getAll("file").filter((f): f is File => f instanceof File);
	if (files.length === 0) throw new HttpError(400, "no files");
	if (files.length > MAX_FILES)
		throw new HttpError(400, `at most ${MAX_FILES} files at once`);
	const out: IngestResult[] = [];
	let budget = MAX_UNPACKED_BYTES;
	for (const f of files) {
		const bytes = new Uint8Array(await f.arrayBuffer());
		const name = f.name.slice(0, 200);
		if (!isZip(bytes)) {
			budget -= bytes.byteLength;
			out.push(
				budget < 0
					? {
							file: name,
							status: "error",
							runId: null,
							reason: ZIP_REASON.too_large,
						}
					: ingestFit(name, bytes, tz),
			);
			continue;
		}
		let entries: { name: string; data: Uint8Array }[];
		try {
			entries = unzip(bytes, { maxTotal: Math.max(0, budget) });
		} catch (e) {
			out.push({
				file: name,
				status: "error",
				runId: null,
				reason: e instanceof ZipError ? ZIP_REASON[e.code] : ZIP_REASON.corrupt,
			});
			continue;
		}
		for (const e of entries) budget -= e.data.byteLength;
		if (entries.length === 0)
			out.push({
				file: name,
				status: "skipped",
				runId: null,
				reason: "No FIT files in the zip.",
			});
		for (const e of entries)
			out.push(ingestFit(e.name.split(/[\\/]/).pop() ?? e.name, e.data, tz));
	}
	const ok = out.some(accepted) || out.some((r) => r.status === "skipped");
	return json(
		ok
			? out
			: {
					error: out[0]?.reason ?? "Nothing in the upload could be read.",
					results: out,
				},
		{ status: ok ? 200 : 422 },
	);
}

/** The original file of a run, for download or re-parsing. */
export function runFile(id: string): { name: string; data: Uint8Array } {
	const r = runRow(id);
	if (!r.fitFileId) throw new HttpError(404, "no file");
	const f = db
		.select()
		.from(fitFiles)
		.where(owned(fitFiles, r.fitFileId))
		.get();
	if (!f) throw new HttpError(404, "no file");
	return { name: f.filename, data: new Uint8Array(f.data) };
}

// --- pain check-ins ----------------------------------------------------------------------

export const checkinInput = z.object({
	kind: z.enum(["after_run", "next_morning"]),
	score: z.number().int().min(0).max(10),
	area: z.enum(PAIN_AREAS).nullable().default(null),
	limp: z.boolean().default(false),
	swelling: z.boolean().default(false),
	note: z.string().max(500).default(""),
});

export function saveCheckin(
	runId: string,
	input: z.infer<typeof checkinInput>,
): void {
	runRow(runId);
	db.insert(painCheckins)
		.values({
			id: crypto.randomUUID(),
			userId: uid(),
			runId,
			kind: input.kind,
			score: input.score,
			area: input.score > 0 || input.limp || input.swelling ? input.area : null,
			limp: input.limp,
			swelling: input.swelling,
			note: input.note,
		})
		.onConflictDoUpdate({
			target: [painCheckins.runId, painCheckins.kind],
			set: {
				score: input.score,
				area: input.area,
				limp: input.limp,
				swelling: input.swelling,
				note: input.note,
				createdAt: Date.now(),
			},
		})
		.run();
}

const flagNote = (runId: string) => `run:${runId}`;

/**
 * The run gate feeds the lifting pain flags (red-flags.ts regions), so a knee that went red on
 * a run also holds leg-day increases. One flag per run, replaced when the morning check changes
 * the gate.
 */
export function syncGateFlag(
	runId: string,
	gate: Gate | null,
	area: PainArea | null,
	now = Date.now(),
): void {
	db.transaction((tx) => {
		tx.delete(painFlags)
			.where(
				mineAnd(
					painFlags,
					eq(painFlags.note, flagNote(runId)),
					isNull(painFlags.clearedAt),
				),
			)
			.run();
		if (gate !== "red" && gate !== "amber") return;
		const region = regionOfArea(area) ?? (area == null ? "knee" : null);
		if (!region) return;
		tx.insert(painFlags)
			.values({
				id: crypto.randomUUID(),
				userId: uid(),
				region,
				level: gate,
				rule: "run_gate",
				note: flagNote(runId),
				createdAt: now,
				expiresAt:
					now + (gate === "red" ? RED_FLAG_DAYS : AMBER_FLAG_DAYS) * DAY,
			})
			.run();
	});
}
