// FIT files: parse running activities (Garmin Connect "Export Original", files copied off the
// watch, Garmin API downloads) and encode structured workouts for the watch. Decoding uses
// fit-file-parser (MIT); encoding uses the small in-repo writer in fit-writer.ts.
import { inflateRawSync } from "node:zlib";
import FitParser from "fit-file-parser";
import type { RunLap, RunSeries } from "#/db/schema/index.ts";
import type { Step } from "#/engine/run/plan.ts";
import { type Field, FitWriter, fitTime, MESG } from "./fit-writer.ts";

export type ParsedRun = {
	startedAt: number;
	/** Local minus UTC, minutes, from the activity message (null if the file has none). */
	utcOffsetMin: number | null;
	sport: string;
	subSport: string | null;
	distanceM: number | null;
	durationS: number;
	movingS: number | null;
	avgHr: number | null;
	maxHr: number | null;
	avgCadence: number | null;
	elevationGainM: number | null;
	laps: RunLap[];
	series: RunSeries;
};

export type ParseResult =
	| { ok: true; run: ParsedRun }
	| {
			ok: false;
			error: "not_fit" | "corrupt" | "no_session" | "not_running";
			detail?: string;
	  };

/** Sports accepted as runs (Garmin FIT sport enum names). */
const RUNNING = new Set(["running"]);
const MAX_POINTS = 600;

/** A decoded message: profile field names in snake_case, scaled, dates as Date. */
type Mesg = Record<string, unknown>;
const num = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) ? v : null;
const time = (v: unknown): number | null =>
	v instanceof Date ? v.getTime() : typeof v === "number" ? v : null;
const round = (v: number | null, digits = 0) =>
	v == null ? null : Math.round(v * 10 ** digits) / 10 ** digits;

/** Running cadence in FIT is strides per minute (one foot); the app shows steps per minute. */
function spm(m: Mesg, kind: "avg" | "record"): number | null {
	const c =
		kind === "record"
			? num(m.cadence)
			: (num(m.avg_running_cadence) ?? num(m.avg_cadence));
	if (c == null) return null;
	const frac =
		num(kind === "record" ? m.fractional_cadence : m.avg_fractional_cadence) ??
		0;
	return Math.round((c + frac) * 2);
}

/** A FIT file starts with a 12- or 14-byte header ending in ".FIT". */
const hasFitHeader = (b: Uint8Array) =>
	b.length >= 12 &&
	(b[0] === 12 || b[0] === 14) &&
	b[8] === 0x2e &&
	b[9] === 0x46 &&
	b[10] === 0x49 &&
	b[11] === 0x54;

/**
 * Decode with the CRC checked. Any failure (bad CRC, truncated or malformed records, decoder
 * exceptions) comes back as an error value; nothing is thrown.
 */
function decode(
	bytes: Uint8Array,
):
	| { ok: true; messages: Record<string, Mesg[] | undefined> }
	| { ok: false; error: "not_fit" | "corrupt"; detail?: string } {
	if (!hasFitHeader(bytes)) return { ok: false, error: "not_fit" };
	let result:
		| { ok: true; messages: Record<string, Mesg[] | undefined> }
		| { ok: false; error: "corrupt"; detail?: string } = {
		ok: false,
		error: "corrupt",
	};
	try {
		new FitParser({ force: false, mode: "list" }).parse(
			Buffer.from(bytes),
			(err, data) => {
				const messages = (data as { messages?: unknown } | undefined)?.messages;
				result =
					err || !messages || typeof messages !== "object"
						? {
								ok: false,
								error: "corrupt",
								detail: err ? String(err) : undefined,
							}
						: {
								ok: true,
								messages: messages as Record<string, Mesg[] | undefined>,
							};
			},
		);
	} catch (e) {
		return {
			ok: false,
			error: "corrupt",
			detail: e instanceof Error ? e.message : String(e),
		};
	}
	return result;
}

export function parseFit(bytes: Uint8Array): ParseResult {
	const d = decode(bytes);
	if (!d.ok) return d;
	const m = d.messages;
	const session = m.session?.[0];
	if (!session) return { ok: false, error: "no_session" };
	const sport = String(session.sport ?? "generic");
	if (!RUNNING.has(sport))
		return { ok: false, error: "not_running", detail: sport };
	const startedAt = time(session.start_time) ?? time(session.timestamp);
	if (startedAt == null) return { ok: false, error: "no_session" };
	const activity = m.activity?.[0];
	// local_timestamp decodes as if it were UTC, so the difference is the offset.
	const utc = time(activity?.timestamp);
	const local = time(activity?.local_timestamp);
	const utcOffsetMin =
		utc != null && local != null ? Math.round((local - utc) / 60_000) : null;

	const laps: RunLap[] = (m.lap ?? []).map((l) => ({
		startMs: time(l.start_time) ?? startedAt,
		seconds:
			round(num(l.total_timer_time) ?? num(l.total_elapsed_time) ?? 0, 1) ?? 0,
		meters: round(num(l.total_distance), 1),
		avgHr: num(l.avg_heart_rate),
		maxHr: num(l.max_heart_rate),
		avgCadence: spm(l, "avg"),
	}));

	const records = (m.record ?? []).filter((r) => time(r.timestamp) != null);
	const step = Math.max(1, Math.ceil(records.length / MAX_POINTS));
	const series: RunSeries = {
		t: [],
		hr: [],
		cadence: [],
		speed: [],
		altitude: [],
	};
	for (let i = 0; i < records.length; i += step) {
		const r = records[i];
		series.t.push(
			Math.round(((time(r.timestamp) as number) - startedAt) / 1000),
		);
		series.hr.push(num(r.heart_rate));
		series.cadence.push(spm(r, "record"));
		series.speed.push(round(num(r.enhanced_speed) ?? num(r.speed), 3));
		series.altitude.push(round(num(r.enhanced_altitude) ?? num(r.altitude), 1));
	}

	return {
		ok: true,
		run: {
			startedAt,
			utcOffsetMin,
			sport,
			subSport: session.sub_sport == null ? null : String(session.sub_sport),
			distanceM: round(num(session.total_distance), 1),
			durationS:
				round(
					num(session.total_elapsed_time) ?? num(session.total_timer_time) ?? 0,
					1,
				) ?? 0,
			movingS: round(num(session.total_timer_time), 1),
			avgHr: num(session.avg_heart_rate),
			maxHr: num(session.max_heart_rate),
			avgCadence: spm(session, "avg"),
			elevationGainM: num(session.total_ascent),
			laps,
			series,
		},
	};
}

// --- workouts for the watch --------------------------------------------------------------

export type WorkoutTarget =
	| { kind: "open" }
	/** Heart-rate zone in bpm (encoded as custom bpm + 100, FIT workout_hr). */
	| { kind: "hr"; low: number; high: number };

/** FIT intensity enum. */
const INTENSITY: Record<Exclude<Step["kind"], "repeat">, number> = {
	warmup: 2,
	run: 0, // active
	walk: 1, // rest
	hard: 0,
	recover: 4, // recovery
	stride: 0,
	cooldown: 3,
};

const STEP_NAME: Record<Exclude<Step["kind"], "repeat">, string> = {
	warmup: "Warm-up walk",
	run: "Easy run",
	walk: "Walk",
	hard: "Hard",
	recover: "Easy jog",
	stride: "Stride",
	cooldown: "Cool-down walk",
};

/** Workout name max length on most watches (FIT string, keep it short). */
const NAME_MAX = 15;
const STRING_BYTES = 16;

/** FIT enum values used below (FIT profile). */
const FILE_TYPE = { activity: 4, workout: 5 } as const;
const MANUFACTURER_DEVELOPMENT = 255;
const SPORT: Record<string, number> = {
	generic: 0,
	running: 1,
	cycling: 2,
	walking: 11,
};
const DURATION = { time: 0, repeatUntilStepsCmplt: 6 } as const;
const TARGET = { heartRate: 1, open: 2 } as const;

function fileId(w: FitWriter, type: number, created: Date) {
	w.message(MESG.fileId, [
		[0, "enum", type],
		[1, "uint16", MANUFACTURER_DEVELOPMENT],
		[2, "uint16", 0],
		[3, "uint32z", 1],
		[4, "uint32", fitTime(created)],
	]);
}

/**
 * A structured FIT workout (file type "workout"): warm-up, run/walk intervals, cool-down, with
 * an easy heart-rate target on easy running steps when one is known. Copy to GARMIN/NewFiles
 * over USB; the watch moves it to its workouts.
 */
export function encodeWorkout(input: {
	name: string;
	steps: readonly Step[];
	easyTarget: WorkoutTarget;
	createdAt?: Date;
}): Uint8Array {
	const out: Field[][] = [];
	const push = (s: Exclude<Step, { kind: "repeat" }>) => {
		const easy = s.kind === "run" || s.kind === "recover";
		const t = easy ? input.easyTarget : { kind: "open" as const };
		out.push([
			[254, "uint16", out.length],
			[0, "string", STEP_NAME[s.kind], STRING_BYTES],
			[1, "enum", DURATION.time],
			[2, "uint32", Math.round(s.seconds * 1000)],
			[3, "enum", t.kind === "hr" ? TARGET.heartRate : TARGET.open],
			// Heart rate: zone 0 means custom; custom values are bpm + 100.
			[4, "uint32", t.kind === "hr" ? 0 : null],
			[5, "uint32", t.kind === "hr" ? Math.round(t.low) + 100 : null],
			[6, "uint32", t.kind === "hr" ? Math.round(t.high) + 100 : null],
			[7, "enum", INTENSITY[s.kind]],
		]);
	};
	for (const s of input.steps) {
		if (s.kind !== "repeat") {
			push(s);
			continue;
		}
		const first = out.length;
		for (const inner of s.steps) if (inner.kind !== "repeat") push(inner);
		out.push([
			[254, "uint16", out.length],
			[1, "enum", DURATION.repeatUntilStepsCmplt],
			[2, "uint32", first],
			[3, "enum", TARGET.open],
			[4, "uint32", s.times],
		]);
	}
	const w = new FitWriter();
	fileId(w, FILE_TYPE.workout, input.createdAt ?? new Date());
	w.message(MESG.workout, [
		[4, "enum", SPORT.running],
		[11, "enum", 0], // sub_sport generic
		[6, "uint16", out.length],
		[8, "string", input.name.slice(0, NAME_MAX), STRING_BYTES],
	]);
	for (const fields of out) w.message(MESG.workoutStep, fields);
	return w.finish();
}

/** Decode a workout file back into its steps (tests, and a check that files decode). */
export function decodeWorkout(bytes: Uint8Array) {
	const d = decode(bytes);
	if (!d.ok) throw new Error(`bad workout file: ${d.error}`);
	const index = (v: unknown) =>
		typeof v === "object" && v && "value" in v
			? (v as { value: unknown }).value
			: v;
	return {
		fileType: d.messages.file_id?.[0]?.type,
		workout: d.messages.workout?.[0],
		steps: (d.messages.workout_step ?? []).map(
			(s): Mesg => ({ ...s, message_index: index(s.message_index) }),
		),
	};
}

// --- synthetic activity (fixtures; no personal data) ---------------------------------------

/**
 * A made-up running activity: steady easy running with laps per km. Used by the tests and the
 * screenshot seed, never shipped as anyone's data.
 */
export function encodeActivity(input: {
	start: Date;
	minutes: number;
	/** Metres per second. */
	speed: number;
	hr?: number;
	/** Steps per minute. */
	cadence?: number;
	sport?: string;
	utcOffsetMin?: number;
}): Uint8Array {
	const w = new FitWriter();
	const t0 = input.start.getTime();
	const at = (s: number) => fitTime(t0 + s * 1000);
	const seconds = Math.round(input.minutes * 60);
	const hr = input.hr ?? 140;
	const cadence = input.cadence ?? 164;
	const sport = SPORT[input.sport ?? "running"] ?? SPORT.generic;
	fileId(w, FILE_TYPE.activity, input.start);
	const lapEvery = Math.round(1000 / input.speed);
	let lapStart = 0;
	const laps: Field[][] = [];
	for (let s = 0; s <= seconds; s += 5) {
		const wave = Math.sin(s / 90);
		w.message(MESG.record, [
			[253, "uint32", at(s)],
			[3, "uint8", Math.round(hr - 12 * Math.exp(-s / 240) + 4 * wave)],
			[4, "uint8", Math.round(cadence / 2 + wave)],
			[5, "uint32", input.speed * s * 100],
			[73, "uint32", input.speed * (1 + 0.04 * wave) * 1000],
			[78, "uint32", (20 + 6 * Math.sin(s / 400) + 500) * 5],
		]);
		if (s - lapStart >= lapEvery || s + 5 > seconds) {
			const len = s - lapStart;
			if (len > 0)
				laps.push([
					[253, "uint32", at(s)],
					[2, "uint32", at(lapStart)],
					[7, "uint32", len * 1000],
					[8, "uint32", len * 1000],
					[9, "uint32", input.speed * len * 100],
					[15, "uint8", hr],
					[16, "uint8", hr + 8],
					[17, "uint8", Math.round(cadence / 2)],
					[25, "enum", sport],
					[254, "uint16", laps.length],
				]);
			lapStart = s;
		}
	}
	for (const l of laps) w.message(MESG.lap, l);
	w.message(MESG.session, [
		[253, "uint32", at(seconds)],
		[2, "uint32", at(0)],
		[5, "enum", sport],
		[6, "enum", 0],
		[7, "uint32", seconds * 1000],
		[8, "uint32", seconds * 1000],
		[9, "uint32", input.speed * seconds * 100],
		[16, "uint8", hr],
		[17, "uint8", hr + 12],
		[18, "uint8", Math.round(cadence / 2)],
		[22, "uint16", 18],
		[25, "uint16", 0],
		[26, "uint16", laps.length],
	]);
	w.message(MESG.activity, [
		[253, "uint32", at(seconds)],
		[0, "uint32", seconds * 1000],
		[1, "uint16", 1],
		[2, "enum", 0], // manual
		[5, "uint32", at(seconds + (input.utcOffsetMin ?? 60) * 60)],
	]);
	return w.finish();
}

// --- ZIP (Garmin exports and API downloads come zipped) ------------------------------------

export type ZipErrorCode =
	| "not_zip"
	| "corrupt"
	| "unsafe_name"
	| "too_many"
	| "too_large"
	| "unsupported";

export class ZipError extends Error {
	constructor(readonly code: ZipErrorCode) {
		super(`zip: ${code}`);
	}
}

export type ZipLimits = {
	/** Entries in the central directory, of any kind. */
	maxEntries: number;
	/** .fit entries extracted. */
	maxFits: number;
	/** Total uncompressed bytes extracted. */
	maxTotal: number;
};

export const ZIP_LIMITS: ZipLimits = {
	maxEntries: 1000,
	maxFits: 100,
	maxTotal: 64 * 1024 * 1024,
};

/** Rejects absolute paths, drive letters, NUL and any ".." segment. */
export function safeZipName(name: string): boolean {
	if (!name || name.includes("\0")) return false;
	if (/^[\\/]/.test(name) || /^[a-zA-Z]:/.test(name)) return false;
	return !name.split(/[\\/]/).some((part) => part === "..");
}

/**
 * The .fit entries of a ZIP archive (stored or deflated), read from the central directory.
 * Other entries are skipped without being decompressed. Every offset is bounds-checked; an
 * unsafe entry name, encryption, ZIP64, too many entries, or more data than the limits allow
 * rejects the whole archive. Declared sizes are checked before inflating, and inflating stops
 * at the declared size, so an entry that expands past it is caught while decompressing.
 */
export function unzip(
	bytes: Uint8Array,
	limits: Partial<ZipLimits> = {},
): { name: string; data: Uint8Array }[] {
	const { maxEntries, maxFits, maxTotal } = { ...ZIP_LIMITS, ...limits };
	const len = bytes.length;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const need = (offset: number, size: number) => {
		if (offset < 0 || offset + size > len) throw new ZipError("corrupt");
	};
	let eocd = -1;
	for (let i = len - 22; i >= Math.max(0, len - 65_557); i--)
		if (view.getUint32(i, true) === 0x06054b50) {
			eocd = i;
			break;
		}
	if (eocd < 0) throw new ZipError("not_zip");
	const count = view.getUint16(eocd + 10, true);
	const cdSize = view.getUint32(eocd + 12, true);
	let p = view.getUint32(eocd + 16, true);
	if (count === 0xffff || p === 0xffffffff) throw new ZipError("unsupported");
	if (count > maxEntries) throw new ZipError("too_many");
	need(p, cdSize);
	const names = new TextDecoder("utf-8", { fatal: false });
	const out: { name: string; data: Uint8Array }[] = [];
	let total = 0;
	for (let i = 0; i < count; i++) {
		need(p, 46);
		if (view.getUint32(p, true) !== 0x02014b50) throw new ZipError("corrupt");
		const flags = view.getUint16(p + 8, true);
		const method = view.getUint16(p + 10, true);
		const compressed = view.getUint32(p + 20, true);
		const size = view.getUint32(p + 24, true);
		const nameLen = view.getUint16(p + 28, true);
		const extraLen = view.getUint16(p + 30, true);
		const commentLen = view.getUint16(p + 32, true);
		const local = view.getUint32(p + 42, true);
		need(p + 46, nameLen);
		const name = names.decode(bytes.subarray(p + 46, p + 46 + nameLen));
		p += 46 + nameLen + extraLen + commentLen;
		if (!safeZipName(name)) throw new ZipError("unsafe_name");
		if (name.endsWith("/") || !/\.fit$/i.test(name)) continue;
		if (flags & 0x1) throw new ZipError("unsupported"); // encrypted
		if (compressed === 0xffffffff || size === 0xffffffff)
			throw new ZipError("unsupported"); // ZIP64
		if (out.length + 1 > maxFits) throw new ZipError("too_many");
		total += size;
		if (total > maxTotal) throw new ZipError("too_large");
		need(local, 30);
		if (view.getUint32(local, true) !== 0x04034b50)
			throw new ZipError("corrupt");
		const start =
			local +
			30 +
			view.getUint16(local + 26, true) +
			view.getUint16(local + 28, true);
		need(start, compressed);
		const raw = bytes.subarray(start, start + compressed);
		let data: Uint8Array;
		if (method === 0) {
			if (compressed !== size) throw new ZipError("corrupt");
			data = raw.slice();
		} else if (method === 8) {
			try {
				// Inflate at most the declared size (+1 to detect overrun).
				data = new Uint8Array(
					inflateRawSync(raw, { maxOutputLength: size + 1 }),
				);
			} catch (e) {
				throw new ZipError(
					e instanceof RangeError ||
						(e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE"
						? "too_large"
						: "corrupt",
				);
			}
			if (data.length > size) throw new ZipError("too_large");
			if (data.length !== size) throw new ZipError("corrupt");
		} else throw new ZipError("unsupported");
		out.push({ name, data });
	}
	return out;
}
export const isZip = (b: Uint8Array) =>
	b.length >= 4 &&
	b[0] === 0x50 &&
	b[1] === 0x4b &&
	b[2] === 0x03 &&
	b[3] === 0x04;
